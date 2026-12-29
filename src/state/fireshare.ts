import { create } from "zustand";
import { commands, type AppError, type ConnectInfo, type FireshareConfig, type FireshareOptions, type Game, type TokenCheck, type UploadMeta } from "../bindings";
import type { ClipRange } from "../lib/approvePeople";
import { told } from "../lib/failure";
import { Failure, IpcError, unwrap, type Result, mayWorkLater } from "../lib/ipc";
import type { JobEnd } from "../lib/jobs";
import { videoIdOf } from "../lib/reviewState";
import { useSettingsDialog } from "./settingsDialog";
import { openLink } from "./links";
import { toast } from "./toasts";

/** What the upload dialog is opened for. */
export type UploadRequest = {
  /** Steam's game name: preselects the Fireshare game. */
  gameName: string;
  defaultTitle: string;
  /** "Upload" or "Export & upload". */
  submitLabel: string;
  /** What the file to upload plays, when known: the people guessed there start ticked. */
  clip: ClipRange | null;
  /** The dialog shows the range of `clip`, which the upload is exported from. */
  showRange: boolean;
  onSubmit: (meta: UploadMeta) => void;
};

/** What stood in the way of the last call to the connected Fireshare. */
type Trouble = "unreachable" | "serverError" | "rejected";

/**
 * What the settings say about the connection, from a test or from how connecting ended. `reconnect`:
 * the stored token is no good for the stored server, so connecting again is the way out.
 */
type Check = { ok: true; user: string } | { ok: false; message: string; details?: string; reconnect?: boolean } | "checking" | null;

type FireshareState = {
  /** `null` until loaded. */
  config: FireshareConfig | null;
  /** From the last call the app made; `null` if it worked, or before the first one. */
  trouble: Trouble | null;
  /** Games and tags of the server, cached for the session. */
  options: FireshareOptions | null;
  request: UploadRequest | null;
  /** Counts the connections; what an earlier one said or was asked says nothing about the one now. */
  connection: number;
  /** For the settings; empty again once they are closed. */
  check: Check;
  /** Connecting through the browser: contacting the server, then waiting for the approval of this code. */
  connecting: ConnectInfo | "starting" | null;
  /** Bumped when the user wants the settings opened at the Fireshare section. */
  settingsSeq: number;
  loadConfig: () => Promise<FireshareConfig>;
  setConfig: (config: FireshareConfig) => void;
  loadOptions: (force?: boolean) => Promise<FireshareOptions>;
  openUpload: (request: UploadRequest) => void;
  closeUpload: () => void;
  openSettings: () => void;
  testConnection: () => Promise<void>;
  /**
   * Connects to the server at `url` through the browser. It goes on when the settings are closed; only
   * `cancelConnect`, another `connect` and the server end it. How it ended is in `check`, or in a toast
   * if the settings are closed by then. Resolves to whether the app is connected now.
   */
  connect: (url: string) => Promise<boolean>;
  cancelConnect: () => void;
};

export const isConfigured = (c: FireshareConfig | null) => !!c?.url && c.hasToken;

/** The Fireshare URL when a server is connected (URL and API token set), else `null`. */
export const connectedServer = (c: FireshareConfig | null): string | null => (isConfigured(c) ? (c?.url ?? null) : null);

export const useConnectedServer = () => useFireshare((s) => connectedServer(s.config));

/** Whether Fireshare is connected to another server than the one of the clip at `url`, its share link. */
export const isElsewhere = (url: string, config: FireshareConfig | null): boolean => {
  const server = connectedServer(config);
  return server !== null && videoIdOf(url, server) === null;
};

/** `call` about the clip at `url`, unless Fireshare is connected to another server by now: that one is not to be asked. */
export async function askingItsServer<T>(url: string, call: () => Promise<T>): Promise<T> {
  if (isElsewhere(url, useFireshare.getState().config)) throw new Failure("Fireshare is connected to another server than this clip's");
  return call();
}

/** How Fireshare is doing. Connected: a server and a token are stored, and the last call didn't say otherwise. */
export type FireshareStatus = "connected" | "notConnected" | Trouble;

export const fireshareStatus = ({ config, trouble }: Pick<FireshareState, "config" | "trouble">): FireshareStatus =>
  isConfigured(config) ? (trouble ?? "connected") : "notConnected";

/** The wait for the browser in Rust, one at a time. */
const CONNECT_JOB = "fireshare-connect";

/** Counts the tries to connect; the end of an earlier one says nothing about the one now. */
let connectTry = 0;

/** Counts what `check` was about; a test that answers after something newer is dropped. */
let checkRun = 0;

export const useFireshare = create<FireshareState>((set, get) => ({
  config: null,
  trouble: null,
  options: null,
  request: null,
  connection: 0,
  check: null,
  connecting: null,
  settingsSeq: 0,
  loadConfig: async () => {
    const config = await unwrap(commands.getFireshareConfig());
    const before = get().config;
    if (config.url === before?.url && config.hasToken === before.hasToken) set({ config });
    else set({ config, trouble: null, connection: get().connection + 1 });
    return config;
  },
  // A new server or token may offer other games and tags.
  setConfig: (config) => {
    set({ config, trouble: null, options: null, connection: get().connection + 1 });
    newCheck(null);
  },
  loadOptions: async (force) => {
    const cached = get().options;
    if (cached && !force) return cached;
    const options = await fireshareCall(commands.fireshareOptions());
    set({ options });
    return options;
  },
  openUpload: (request) => set({ request }),
  closeUpload: () => set({ request: null }),
  openSettings: () => set((s) => ({ request: null, settingsSeq: s.settingsSeq + 1 })),
  testConnection: async () => {
    const show = newCheck("checking");
    try {
      const found = await checkFireshare();
      show(found.kind === "connected" ? { ok: true, user: found.user } : { ok: false, message: found.message, reconnect: true });
    } catch (e) {
      show({ ok: false, ...told(e) });
    }
  },
  connect: async (url) => {
    const mine = ++connectTry;
    const { config, check: before, connecting: earlier } = get();
    const otherServer = url.trim() !== config?.url;
    /** A failed or cancelled try leaves the stored token as rejected as it was. */
    const stillRejected = !otherServer && !!before && before !== "checking" && !before.ok && !!before.reconnect;
    newCheck(null);
    set({ connecting: "starting" });
    let end: Check;
    try {
      if (earlier) await unwrap(commands.cancelJob(CONNECT_JOB));
      const info = await startConnect(url);
      // Without a server connected before, the URL is stored from now on.
      await get().loadConfig();
      if (mine !== connectTry) return false;
      set({ connecting: info });
      // Not awaited: Cancel needs the wait to be running.
      void openLink(info.verificationUrl);
      const user = await unwrap(commands.fireshareConnectWait(CONNECT_JOB));
      const connected = await unwrap(commands.getFireshareConfig());
      if (mine !== connectTry) return false;
      get().setConfig(connected);
      end = { ok: true, user };
    } catch (e) {
      // The start may have stored the URL.
      await get().loadConfig().catch(() => undefined);
      const cancelled = e instanceof IpcError && e.kind === "cancelled";
      end = cancelled ? null : { ok: false, ...told(e), reconnect: stillRejected };
    }
    if (mine !== connectTry) return false;
    set({ connecting: null });
    if (useSettingsDialog.getState().open) newCheck(end ?? (stillRejected ? before : null));
    else if (end?.ok) toast.success(`Connected to Fireshare as ${end.user}`);
    else if (end) toast.error(new Failure(end.message, end.details));
    return end?.ok ?? false;
  },
  cancelConnect: () => void commands.cancelJob(CONNECT_JOB),
}));

/** Shows `check` in the settings; the returned function replaces it, unless something newer has. */
function newCheck(check: Check): (check: Check) => void {
  const mine = ++checkRun;
  useFireshare.setState({ check });
  return (next) => {
    if (mine === checkRun) useFireshare.setState({ check: next });
  };
}

useSettingsDialog.subscribe((s) => {
  if (!s.open) newCheck(null);
});

/** What a failed call says about the connection; `undefined`: nothing. A refusal is an answer, too. */
function troubleOf(kind: AppError["kind"]): Trouble | null | undefined {
  switch (kind) {
    case "unreachable":
    case "serverError":
      return kind;
    case "tokenRejected":
      return "rejected";
    case "fireshare":
    case "correctionReset":
    case "correctionOutdated":
    case "transcriptOutdated":
      return null;
    default:
      return undefined;
  }
}

/** For a call that starts now: notes what its end says about the connection, unless that is another one by then. */
function noteEnd() {
  const startedOn = useFireshare.getState().connection;
  return (trouble: Trouble | null | undefined) => {
    if (trouble !== undefined && startedOn === useFireshare.getState().connection) useFireshare.setState({ trouble });
  };
}

/** `unwrap` for the commands that call the connected Fireshare: its status follows from how they end. */
export async function fireshareCall<T>(call: Promise<Result<T>>): Promise<T> {
  const note = noteEnd();
  try {
    const answer = await unwrap(call);
    note(null);
    return answer;
  } catch (e) {
    if (e instanceof IpcError) note(troubleOf(e.kind));
    throw e;
  }
}

/** The same for a job that may upload. */
export async function fireshareJob(job: Promise<JobEnd>): Promise<JobEnd> {
  const note = noteEnd();
  const end = await job;
  if (end.kind === "done" && end.upload) note(null);
  else if (end.kind === "failed" && end.phase === "upload") note(troubleOf(end.error.kind));
  return end;
}

/** Tests the connection. A rejected token is an answer here, not an error. */
export async function checkFireshare(): Promise<TokenCheck> {
  const note = noteEnd();
  const found = await fireshareCall(commands.fireshareCheck());
  if (found.kind === "rejected") note("rejected");
  return found;
}

/** Starts connecting to the server at `url`. A server connected before stays the connected one until the approval. */
export async function startConnect(url: string): Promise<ConnectInfo> {
  const before = useFireshare.getState().config;
  try {
    return await unwrap(commands.fireshareConnectStart(url));
  } catch (e) {
    await useFireshare.getState().loadConfig().catch(() => undefined);
    // Another server not answering says nothing about the connected one.
    if (mayWorkLater(e) && url.trim() === before?.url) noteEnd()(e.kind);
    throw e;
  }
}

/** `Deadlock – 17 Oct 2026, 21:03`. */
export function defaultTitle(gameName: string, at: Date): string {
  if (Number.isNaN(at.getTime())) return gameName;
  return `${gameName} – ${at.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`;
}

const simplify = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** The Fireshare game for a Steam game: the last choice, else one with the same name. */
export function guessGame(games: Game[], steamGame: string, remembered: number | null): number | null {
  if (remembered !== null && games.some((g) => g.id === remembered)) return remembered;
  const key = simplify(steamGame);
  return games.find((g) => simplify(g.name) === key)?.id ?? null;
}
