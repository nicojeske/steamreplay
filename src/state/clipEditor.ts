import { create } from "zustand";
import type { QueueEntry } from "../lib/reviewQueue";
import { useUi } from "./ui";

/** What the open editor says about its edits, replaced on every change, and what can be done with them. */
export type ClipEdits = {
  /** Everything is on Fireshare. */
  stored: boolean;
  /** Why the last save failed, until one succeeds. */
  error: string | null;
  /** Fireshare refused a save, as the clip was changed or its Correction reset, which cost the last edit; the editor says so. */
  lost: boolean;
  /** Takes the text in an open word field as an edit. */
  finishTyping: () => void;
  /** Sends what is not stored yet. */
  flush: () => void;
  /** Drops what is not stored yet; nothing is sent any more. */
  discard: () => void;
};

type Store = {
  /** The clip open in the clip editor, which takes the main area while it is set. */
  entry: QueueEntry | null;
  /** Counts what `openClipEditor` opened, the clip already open included; the editor takes the focus each time. */
  openings: number;
  /** `null` until the open clip's transcript is loaded. */
  edits: ClipEdits | null;
  /** The question "Keep editing or Discard?" is shown; `answerLeave` answers it. */
  asking: boolean;
};

export const useClipEditor = create<Store>(() => ({ entry: null, openings: 0, edits: null, asking: false }));

/** How long leaving waits for the last save before it asks (ms). */
const SLOW_SAVE_MS = 2_000;

/** Ends the wish to leave that is waiting for the last save or for an answer. */
let decide: ((leave: boolean) => void) | null = null;

/**
 * Every way out of the open clip asks here first: closing it, opening another clip or a recording,
 * quitting, installing an update. True once the clip may be left: at once if everything is stored,
 * else after the last edit was stored or discarded. False: stay, because the person wants to keep
 * editing, because a refused save cost the last edit, or because a newer wish to leave took over. Open
 * and close clips with `openClipEditor` and `closeClipEditor`, which call this.
 */
export function leaveClip(): Promise<boolean> {
  decide?.(false);
  useClipEditor.getState().edits?.finishTyping();
  const { edits } = useClipEditor.getState();
  if (!edits || edits.stored) return Promise.resolve(true);
  const ask = () => useClipEditor.setState({ asking: true });
  return new Promise((resolve) => {
    const slow = setTimeout(ask, SLOW_SAVE_MS);
    decide = (leave) => {
      decide = null;
      clearTimeout(slow);
      useClipEditor.setState({ asking: false });
      resolve(leave);
    };
    if (edits.error !== null) ask();
    else edits.flush();
  });
}

/** Answers the leave question: discard the edit and leave, or stay. Without a question, nothing happens. */
export function answerLeave(discard: boolean) {
  const answered = decide;
  if (!answered) return;
  if (discard) useClipEditor.getState().edits?.discard();
  answered(discard);
}

/** The open editor reports its edits here on every change; `null` when it has none to report. */
export function setClipEdits(edits: ClipEdits | null) {
  useClipEditor.setState({ edits });
  if (!decide) return;
  if (edits?.lost) decide(false);
  else if (!edits || edits.stored) decide(true);
  else if (edits.error !== null) useClipEditor.setState({ asking: true });
}

/**
 * Opens `entry` in the clip editor, once the clip open now may be left. False if it stays. The editor
 * takes the focus, also if `entry` is open already. The Jobs panel switches to To review, where the clip
 * is marked; a hidden one stays hidden, and one that floats over the rest closes.
 */
export async function openClipEditor(entry: QueueEntry): Promise<boolean> {
  if (useClipEditor.getState().entry?.videoId !== entry.videoId && !(await leaveClip())) return false;
  useClipEditor.setState((s) => ({ entry, openings: s.openings + 1 }));
  useUi.getState().set({ jobsTab: "review", floating: null });
  return true;
}

/** Closes the clip editor, once the clip may be left. False if it stays open. */
export async function closeClipEditor(): Promise<boolean> {
  if (!(await leaveClip())) return false;
  useClipEditor.setState({ entry: null });
  return true;
}
