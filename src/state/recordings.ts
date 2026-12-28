// The recordings of the Library and the one that is open: what is read, what is on its way, and what failed.

import { create } from "zustand";
import { commands, type DiscoveryInfo, type SessionDetail, type SessionSummary } from "../bindings";
import { failedTo } from "../lib/failure";
import { errorMessage, Failure, IpcError, unwrap } from "../lib/ipc";
import { recordingName } from "../lib/library";
import { loadHighlightCounts } from "./highlightCounts";
import { readRecording } from "./openRecording";
import { toast } from "./toasts";
import { useUi } from "./ui";
import { setVideoStart } from "./videoStart";

/** How far the selected recording is. */
export type OpenRecording = { kind: "opening" } | { kind: "failed"; message: string; details: string | undefined } | { kind: "ready"; detail: SessionDetail };

type Store = {
  /** `null` until the list was read once. */
  sessions: readonly SessionSummary[] | null;
  /** Why there is no list; `null` while it is read or once it is there. */
  listError: string | null;
  /** The list is being read, for the first time or again. */
  reading: boolean;
  /** The folders that were looked in, as last read, and why they can't be told. */
  info: DiscoveryInfo | null;
  infoError: string | null;
  /** The recording picked last, and what became of it; both `null` while none is. */
  selectedId: string | null;
  recording: OpenRecording | null;
};

export const useRecordings = create<Store>(() => ({
  sessions: null,
  listError: null,
  reading: false,
  info: null,
  infoError: null,
  selectedId: null,
  recording: null,
}));

/** Count the reads of the list and of a recording; an answer that a newer read overtook is dropped. */
let listSeq = 0;
let openSeq = 0;

/**
 * Reads the list and, by itself, the checked folders. The first list reopens the recording of the
 * last run; a later one reads the open recording again. When a list is there already, a failure
 * keeps it and toasts.
 */
export async function loadRecordings(): Promise<void> {
  const seq = ++listSeq;
  useRecordings.setState({ reading: true, listError: null });
  const folders = unwrap(commands.getDiscoveryInfo()).then(
    (info) => seq === listSeq && useRecordings.setState({ info, infoError: null }),
    (e: unknown) => seq === listSeq && useRecordings.setState({ infoError: errorMessage(e) }),
  );
  try {
    const sessions = await unwrap(commands.listSessions());
    // Before the list shows, so a short recording with suggestions isn't hidden at first.
    await loadHighlightCounts(sessions.map((s) => s.id));
    if (seq === listSeq) showList(sessions);
  } catch (e) {
    if (seq !== listSeq) return;
    if (useRecordings.getState().sessions) toast.error(e);
    else useRecordings.setState({ listError: errorMessage(e) });
  } finally {
    if (seq === listSeq) useRecordings.setState({ reading: false });
  }
  await folders;
}

function showList(sessions: readonly SessionSummary[]) {
  const { recording } = useRecordings.getState();
  const open = recording?.kind === "ready" ? recording.detail.summary.id : null;
  // The open one's times go with the footage on screen until it is read again too.
  for (const s of sessions) if (s.id !== open) setVideoStart(s.id, s.offsetS);
  if (sessions.length === 0) {
    openSeq++;
    useRecordings.setState({ sessions, selectedId: null, recording: null });
    return;
  }
  const last = useUi.getState().lastSessionId;
  const id = useRecordings.getState().selectedId ?? (sessions.some((s) => s.id === last) ? last : null);
  if (id === null) useRecordings.setState({ sessions });
  else void read(id, { sessions });
}

/** Opens recording `id`, also after it failed to. Nothing if it is open or opening already. A Library that floats over the rest closes. */
export async function openRecording(id: string): Promise<void> {
  useUi.getState().set({ lastSessionId: id, floating: null });
  const { selectedId, recording } = useRecordings.getState();
  if (selectedId === id && recording?.kind !== "failed") return;
  await read(id);
}

/** Reads recording `id` and shows it; `patch` goes into the store at once. One that is open stays so meanwhile, and if it fails. */
async function read(id: string, patch: Partial<Store> = {}) {
  const seq = ++openSeq;
  const { recording } = useRecordings.getState();
  const isOpen = recording?.kind === "ready" && recording.detail.summary.id === id;
  useRecordings.setState({ ...patch, selectedId: id, ...(!isOpen && { recording: { kind: "opening" } }) });
  try {
    const { detail, show } = await readRecording(id);
    if (seq !== openSeq) return;
    show();
    useRecordings.setState({ recording: { kind: "ready", detail } });
  } catch (e) {
    if (seq !== openSeq) return;
    // The list may have lost it by now; the open one still says what it is called.
    const known = [...(isOpen ? [recording.detail.summary] : []), ...(useRecordings.getState().sessions ?? [])];
    const failure = cannot(isOpen ? "refresh" : "open", id, known, e);
    if (isOpen) toast.error(failure);
    else useRecordings.setState({ recording: { kind: "failed", message: failure.message, details: failure.details } });
  }
}

/** That recording `id` can't be opened or read again, and why. A "not found" names it by its id, which is for Copy. */
function cannot(what: "open" | "refresh", id: string, known: readonly SessionSummary[], e: unknown): Failure {
  const deed = `${what} ${recordingName(id, known) ?? "the recording"}`;
  if (e instanceof IpcError && e.kind === "notFound") return new Failure(`Could not ${deed}: it is gone, or its drive is not connected.`, e.message);
  return failedTo(deed, e);
}
