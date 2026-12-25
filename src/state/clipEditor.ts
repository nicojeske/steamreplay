import { create } from "zustand";
import { nextClip, type QueueEntry } from "../lib/reviewQueue";
import { claimClip, isReporting, reportsSettled, resumeReporting, startReporting, stopReporting, takesReports, withdrawClip, type Claim } from "./reviewing";
import { reviewQueueNow } from "./reviewStates";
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
  /** How many of the open clip's words are selected, and whether they can be edited now: what a letter does depends on it (`shortcuts.ts`). */
  selectedWords: number;
  editable: boolean;
  /** `null` until the open clip's transcript is loaded. */
  edits: ClipEdits | null;
  /** The question "Keep editing or Discard?" is shown; `answerLeave` answers it. */
  asking: boolean;
  /** The clip that is about to open, by its video id: Fireshare is asked who has it, or a question is shown. */
  opening: string | null;
  /** The question "Tim is reviewing this clip. Open anyway?" is shown; `answerTaken` answers it. */
  taken: { title: string; names: readonly string[] } | null;
};

export const useClipEditor = create<Store>(() => ({ entry: null, openings: 0, selectedWords: 0, editable: false, edits: null, asking: false, opening: null, taken: null }));

/** How long leaving waits for the last save before it asks (ms). */
const SLOW_SAVE_MS = 2_000;

/** Ends the wish to leave that is waiting for the last save or for an answer. */
let decide: ((leave: boolean) => void) | null = null;

/** Ends the question whether to open a clip others have open. */
let decideTaken: ((open: boolean) => void) | null = null;

/** Counts the wishes to open, close or leave a clip. */
let wishes = 0;

/** A new wish takes over from the one before, and from its question. The returned function says whether it is still the newest. */
function newWish(): () => boolean {
  const mine = ++wishes;
  decide?.(false);
  decideTaken?.(false);
  useClipEditor.setState({ opening: null });
  return () => mine === wishes;
}

/**
 * Every way out of the open clip asks here first: closing it, opening another clip or a recording,
 * quitting, installing an update. True once the clip may be left: at once if everything is stored,
 * else after the last edit was stored or discarded. False: stay, because the person wants to keep
 * editing, because a refused save cost the last edit, or because a newer wish to leave took over. Open
 * and close clips with `openClipEditor` and `closeClipEditor`, which call this.
 */
export function leaveClip(): Promise<boolean> {
  newWish();
  return mayLeave();
}

function mayLeave(): Promise<boolean> {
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

/** Asks whether to open `entry` although others have it open. */
function askTaken({ title }: QueueEntry, names: readonly string[]): Promise<boolean> {
  useClipEditor.setState({ taken: { title, names } });
  return new Promise((resolve) => {
    decideTaken = (open) => {
      decideTaken = null;
      useClipEditor.setState({ taken: null });
      resolve(open);
    };
  });
}

/** Answers that question: open the clip anyway, or leave everything as it is. Without a question, nothing happens. */
export function answerTaken(open: boolean) {
  decideTaken?.(open);
}

/**
 * Opens `entry` in the clip editor: asks first if others have it open, then once more if the clip open now
 * has an unsaved edit. False if it doesn't open, or if it is about to already. The editor takes the
 * focus, also if `entry` is open already. The Jobs panel switches to To review, where the clip is marked; a
 * hidden one stays hidden, and one that floats over the rest closes.
 */
export async function openClipEditor(entry: QueueEntry): Promise<boolean> {
  const { entry: open, opening } = useClipEditor.getState();
  if (opening === entry.videoId) return false;
  const wanted = newWish();
  if (open?.videoId === entry.videoId) {
    show(entry);
    return true;
  }
  useClipEditor.setState({ opening: entry.videoId });
  const claim = takesReports(entry) ? await claimClip(entry, wanted) : "unknown";
  if (!wanted()) return false;
  if (typeof claim === "object" && !(await askTaken(entry, claim.takenBy))) {
    if (wanted()) useClipEditor.setState({ opening: null });
    return false;
  }
  return enter(entry, claim, wanted);
}

/**
 * Opens the clip after the open one in To review that nobody else has open, also if one was taken since the
 * list was read. False if there is none, which the list then says, or if the open clip stays.
 */
export async function openNextClip(): Promise<boolean> {
  const { entry: current, opening } = useClipEditor.getState();
  if (!current || opening !== null) return false;
  const wanted = newWish();
  for (;;) {
    const next = nextClip(reviewQueueNow(), current);
    useClipEditor.setState({ opening: next?.videoId ?? null });
    if (!next) return false;
    const claim = takesReports(next) ? await claimClip(next, wanted) : "unknown";
    if (!wanted()) return false;
    // The list knows by now that this one is taken.
    if (typeof claim !== "object") return enter(next, claim, wanted);
  }
}

/** Opens a clip nobody has to be asked about any more, once the one open now may be left. */
async function enter(entry: QueueEntry, claim: Claim, wanted: () => boolean): Promise<boolean> {
  if (!(await mayLeave())) {
    if (claim === "reported") withdrawClip(entry);
    if (wanted()) useClipEditor.setState({ opening: null });
    return false;
  }
  startReporting(entry, claim);
  show(entry);
  return true;
}

function show(entry: QueueEntry) {
  useClipEditor.setState((s) => ({ entry, openings: s.openings + 1, opening: null }));
  useUi.getState().set({ jobsTab: "review", floating: null });
}

/** Closes the clip editor, once the clip may be left. False if it stays open. */
export async function closeClipEditor(): Promise<boolean> {
  if (!(await leaveClip())) return false;
  stopReporting();
  useClipEditor.setState({ entry: null });
  return true;
}

/** A clip is open, or about to be. */
export function clipEditorInUse(): boolean {
  const { entry, opening } = useClipEditor.getState();
  return entry !== null || opening !== null;
}

/**
 * Before the window closes: like `closeClipEditor`, but the clip stays on screen, and Fireshare hears first that it
 * was left. The window can still be used during that wait, so an edit or another clip is left the same way.
 */
export async function leaveToQuit(): Promise<boolean> {
  for (;;) {
    if (!(await leaveClip())) {
      // The clip stays open; its report may be withdrawn already.
      const { entry } = useClipEditor.getState();
      if (entry) resumeReporting(entry);
      return false;
    }
    stopReporting();
    await reportsSettled();
    useClipEditor.getState().edits?.finishTyping();
    const { opening, edits } = useClipEditor.getState();
    if (!isReporting() && opening === null && (edits?.stored ?? true)) return true;
  }
}
