import type { CorrectionSave } from "../bindings";
import type { SaveBody } from "./correctionModel";
import { errorMessage, IpcError } from "./ipc";

/**
 * Debounced autosave of a Correction, as in Fireshare's web editor (`correctionAutosave.js`). Every
 * save is whole; it says which Correction it extends (`null` starts one). One save is in flight at a
 * time, so a save made after a Correction was started extends the id that start returned.
 *
 * Fireshare refuses a save that extends a Correction that no longer exists (reverted, or replaced
 * by a forced re-run) with the `correctionReset` error kind: the saver stops and calls `onReset`.
 */

export type SaveStatus = "idle" | "pending" | "saving" | "saved" | "error" | "reset";

export type SaveState = { status: SaveStatus; error: string | null; correctionId: string | null };

type Options = {
  /** Stores a save; resolves with the Correction's id. */
  send: (body: CorrectionSave) => Promise<{ id: string }>;
  /** The Correction the editor opened with. */
  correctionId: string | null;
  delay?: number;
  onChange?: (state: SaveState) => void;
  onReset?: () => void;
};

/** Fireshare's message for a refusal (missing edit rights, malformed save), else what went wrong. */
const refusalMessage = (e: unknown) => (e instanceof IpcError ? e.message : errorMessage(e)) || "Could not save the correction.";

export function createAutosaver({ send, correctionId, delay = 1500, onChange = () => {}, onReset = () => {} }: Options) {
  let id = correctionId;
  /** The newest body not yet sent. */
  let waiting: SaveBody | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight = false;
  let state: SaveState = { status: "idle", error: null, correctionId: id };
  let waiters: ((s: SaveState) => void)[] = [];

  const idle = () => !inFlight && !waiting;
  const notify = () => {
    if (!idle()) return;
    waiters.forEach((resolve) => resolve(state));
    waiters = [];
  };
  const set = (patch: Partial<SaveState>) => {
    state = { ...state, ...patch, correctionId: id };
    onChange(state);
  };

  const fire = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (inFlight || !waiting || state.status === "reset") return;
    const body: CorrectionSave = { extends: id, ...waiting };
    waiting = null;
    inFlight = true;
    set({ status: "saving", error: null });
    send(body).then(
      (meta) => {
        inFlight = false;
        id = meta.id;
        if (waiting) {
          set({ status: "pending" });
          fire();
        } else set({ status: "saved" });
        notify();
      },
      (e: unknown) => {
        inFlight = false;
        if (e instanceof IpcError && e.kind === "correctionReset") {
          waiting = null;
          set({ status: "reset", error: refusalMessage(e) });
          onReset();
        } else set({ status: "error", error: refusalMessage(e) });
        notify();
      },
    );
  };

  return {
    /** An edit happened; `body` is the whole doc to save. */
    edit(body: SaveBody) {
      if (state.status === "reset") return;
      waiting = body;
      if (timer) clearTimeout(timer);
      timer = setTimeout(fire, delay);
      if (!inFlight) set({ status: "pending" });
    },
    /** Sends a waiting edit now (the editor is closing, or a review action needs it stored). */
    flush() {
      fire();
    },
    /** Resolves with the state once nothing is waiting or in flight (call `flush()` first). */
    settled: (): Promise<SaveState> => (idle() ? Promise.resolve(state) : new Promise((resolve) => waiters.push(resolve))),
    state: () => state,
    /** True while an edit is not yet stored. */
    dirty: () => waiting !== null || inFlight,
    dispose() {
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

export type Autosaver = ReturnType<typeof createAutosaver>;
