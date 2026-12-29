import { errorDetails, errorMessage, IpcError, mayWorkLater } from "./ipc";

/**
 * Stores edits one save at a time and keeps each until it is stored. A failed save stays waiting,
 * merged with what was edited since. It is sent again with the next edit, on `flush()`, and by itself
 * with growing pauses when Fireshare could not be reached or failed itself (`mayWorkLater`); a refusal
 * such as missing rights is not repeated by itself. The Correction and the Speaker names each have one.
 */

export type SaveStatus = "idle" | "pending" | "saving" | "saved" | "error" | "refused";

/** `error` is why the last save failed, with its technical `details`. It stays until a save succeeds, also while one is sent again. */
export type SaverState = { status: SaveStatus; error: string | null; details?: string };

/** The pauses before a failed save is sent again (ms); the last one repeats. */
const RETRY_PAUSES = [2_000, 5_000, 10_000, 30_000, 60_000];

type Options<T> = {
  send: (value: T) => Promise<void>;
  /** What to send for an edit and a newer one that both wait. */
  merge: (older: T, newer: T) => T;
  /** How long to wait for further edits before sending (ms). */
  delay: number;
  onChange?: (state: SaverState) => void;
  /**
   * The save was refused because its Correction is gone (`correctionReset`), or the clip was changed
   * (`correctionOutdated`) or transcribed again (`transcriptOutdated`) since it was loaded: the edit is
   * dropped and nothing more is sent.
   */
  onRefused?: (refusal: IpcError) => void;
};

/** Fireshare's message for a refusal (missing edit rights, malformed save), else what went wrong. */
const failure = (e: unknown) => ({ error: errorMessage(e) || "Fireshare did not store it.", details: errorDetails(e) });
const NO_FAILURE = { error: null, details: undefined };
const REFUSALS: IpcError["kind"][] = ["correctionReset", "correctionOutdated", "transcriptOutdated"];
const isRefusal = (e: unknown): e is IpcError => e instanceof IpcError && REFUSALS.includes(e.kind);

export function createSaver<T>({ send, merge, delay, onChange = () => {}, onRefused = () => {} }: Options<T>) {
  /** What is not yet stored and not in flight. */
  let waiting: T | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;
  let held = false;
  /** Refused or disposed: nothing is sent any more. */
  let over = false;
  let failures = 0;
  /** Counts `drop()`s: a save that fails after one is not kept. */
  let drops = 0;
  let state: SaverState = { status: "idle", error: null };
  let waiters: (() => void)[] = [];

  const settledNow = () => !inFlight && (waiting === null || state.status === "error");
  const notify = () => {
    if (!settledNow()) return;
    waiters.forEach((resolve) => resolve());
    waiters = [];
  };
  const set = (patch: Partial<SaverState>) => {
    state = { ...state, ...patch };
    onChange(state);
  };
  const cancelTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  const fireIn = (ms: number) => {
    cancelTimer();
    timer = setTimeout(fire, ms);
  };

  const stored = () => {
    inFlight = false;
    failures = 0;
    if (over) return notify();
    if (waiting !== null) {
      set({ status: "pending", ...NO_FAILURE });
      fire();
    } else set({ status: "saved", ...NO_FAILURE });
    notify();
  };

  const failed = (e: unknown, sent: T, dropsAtSend: number) => {
    inFlight = false;
    if (over) return notify();
    if (isRefusal(e)) {
      drop();
      over = true;
      set({ status: "refused", ...failure(e) });
      onRefused(e);
      return notify();
    }
    const newer = waiting;
    const kept = dropsAtSend === drops;
    if (kept) {
      failures += 1;
      waiting = newer === null ? sent : merge(sent, newer);
      set({ status: newer === null ? "error" : "pending", ...failure(e) });
    } else set({ status: newer === null ? "idle" : "pending" });
    if (!held) {
      // An edit made meanwhile has not been tried yet, so it is sent whatever became of the older one.
      if (newer !== null) timer ??= setTimeout(fire, delay);
      else if (kept && mayWorkLater(e)) fireIn(RETRY_PAUSES[Math.min(failures, RETRY_PAUSES.length) - 1]);
    }
    notify();
  };

  function fire() {
    cancelTimer();
    if (inFlight || held || over || waiting === null) return;
    const sent = waiting;
    const dropsAtSend = drops;
    waiting = null;
    inFlight = true;
    set({ status: "saving" });
    send(sent).then(stored, (e: unknown) => failed(e, sent, dropsAtSend));
  }

  /** Forgets what waits; a save in flight is neither kept nor reported if it fails. */
  function drop() {
    cancelTimer();
    waiting = null;
    failures = 0;
    drops += 1;
  }

  return {
    edit(value: T) {
      if (over) return;
      waiting = waiting === null ? value : merge(waiting, value);
      if (!inFlight) set({ status: "pending" });
      if (!held) fireIn(delay);
    },
    /** Changes what waits, if anything does. */
    amend(change: (waiting: T) => T) {
      if (waiting !== null) waiting = change(waiting);
    },
    /** Sends what waits now, also what was refused before. */
    flush() {
      fire();
    },
    /** Sends nothing until `release()`, which sends what waits. */
    hold() {
      held = true;
      cancelTimer();
    },
    release() {
      held = false;
      fire();
    },
    /** Resolves once everything is stored or the last save failed (call `flush()` first). */
    settled: (): Promise<void> => (settledNow() ? Promise.resolve() : new Promise((resolve) => waiters.push(resolve))),
    state: () => state,
    /** True while an edit is not yet stored. */
    dirty: () => waiting !== null || inFlight,
    /** Forgets what waits, because something else stores it. */
    drop() {
      drop();
      if (!over) set({ status: "idle", ...NO_FAILURE });
      notify();
    },
    /** Drops what waits and ends the saver: no retry and no callback, even if an answer still comes. */
    dispose() {
      drop();
      over = true;
      notify();
    },
  };
}

export type Saver<T> = ReturnType<typeof createSaver<T>>;

/** The more urgent status first. */
const URGENCY: SaveStatus[] = ["refused", "saving", "pending", "error", "saved", "idle"];

/** The state of two savers as one: `saved` only once neither has anything left to store. */
export function joinStates(a: SaverState, b: SaverState): SaverState {
  const { error, details } = a.error !== null ? a : b;
  return { status: URGENCY.find((s) => s === a.status || s === b.status) ?? "idle", error, details };
}
