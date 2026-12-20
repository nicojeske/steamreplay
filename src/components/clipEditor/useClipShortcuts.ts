import { moveWords, splitWords, unsureWord, type OnClash, type Word } from "../../lib/correctionModel";
import { useShortcut } from "../../lib/shortcuts";
import { nudge } from "./nudge";
import { seekClip, toggleClip, useClipPlayback } from "./playback";
import type { Range } from "./SpeakersLane";
import type { ClipReviewEditor } from "./useClipReview";

/** J/K seek to a little before the unsure word, so Space plays it in context. */
const JUMP_LEAD_S = 0.4;

type Args = {
  ed: ClipReviewEditor;
  /** The clip file's URL; `null` until it can play. */
  src: string | null;
  words: readonly Word[];
  labels: readonly string[];
  nameOf: (label: string) => string;
  selected: ReadonlySet<string>;
  range: Range | null;
  setRange: (r: Range | null) => void;
  /** Says what a key did, or why it did nothing. */
  setFlash: (message: string) => void;
  /** Flashes why a relabel was refused (one Speaker's words would overlap). */
  onClash: OnClash;
  reviewed: boolean;
  editable: boolean;
  close: () => void;
  /** The Clip's length: nothing is nudged past it. */
  duration: number;
};

/** The clip editor's keys (see `shortcuts.ts`): play, unsure words, Speakers, nudges, undo, redo, review, Esc. */
export function useClipShortcuts({ ed, src, words, labels, nameOf, selected, range, setRange, setFlash, onClash, reviewed, editable, close, duration }: Args) {
  const { apply } = ed;
  const jump = (dir: 1 | -1) => {
    // Step from the selected word, not only the playhead.
    const now = useClipPlayback.getState().t;
    const from = range ? (dir === 1 ? Math.max(now, range.a) : Math.min(now, range.a)) : now;
    const w = unsureWord(words, from, dir);
    if (!w) return setFlash("No more unsure words that way");
    seekClip(Math.max(0, w.start - JUMP_LEAD_S));
    setRange({ a: w.start, b: w.end });
  };

  useShortcut("clipPlayPause", toggleClip, src !== null);
  useShortcut("nextUnsure", () => jump(1), ed.doc !== null);
  useShortcut("prevUnsure", () => jump(-1), ed.doc !== null);
  useShortcut(
    "moveToSpeaker",
    (e) => {
      const label = labels[Number(e.key) - 1] as string | undefined;
      if (!label) return setFlash(`No Speaker ${e.key}`);
      if (!selected.size) return setFlash("Select words on the Speakers lane first");
      const moving = words.filter((w) => selected.has(w.id) && w.speaker !== label).length;
      if (!moving) return setFlash(`Already ${nameOf(label)}`);
      if (apply((d) => moveWords(d, [...selected], label, onClash))) setFlash(`${moving} word(s) → ${nameOf(label)}`);
    },
    editable,
  );
  useShortcut(
    "splitSpeaker",
    () => {
      if (!selected.size) return setFlash("Select words on the Speakers lane first");
      if (apply((d) => splitWords(d, [...selected], onClash))) setFlash(`Split ${selected.size} word(s) into a new Speaker`);
    },
    editable,
  );
  // Taken even with nothing to nudge, so Alt+← never navigates the webview back.
  const nudgeKey = (e: KeyboardEvent) => {
    if (!editable) return;
    const n = nudge(words, [...selected], range, { dir: e.key === "ArrowLeft" ? -1 : 1, big: e.shiftKey, endOnly: e.ctrlKey }, duration);
    if (!n) return;
    if ("flash" in n) return setFlash(n.flash);
    if (apply(n.op, n.mergeKey)) setRange(n.range);
  };
  useShortcut("nudgeWords", nudgeKey);
  useShortcut("nudgeWordEnd", nudgeKey);
  useShortcut("undoEdit", () => {
    if (!ed.canUndo) return setFlash("Nothing to undo");
    ed.undo();
  });
  useShortcut("redoEdit", () => {
    if (!ed.canRedo) return setFlash("Nothing to redo");
    ed.redo();
  });
  useShortcut("markReviewed", () => {
    if (reviewed) return setFlash("Already reviewed");
    if (editable) void ed.setReviewed(true);
  });
  useShortcut("clipEscape", () => {
    if (range) setRange(null);
    else close();
  });
}
