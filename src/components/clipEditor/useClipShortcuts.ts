import { useLayoutEffect, useRef } from "react";
import { moveWords, spanOf, splitWords, unsureWord, wordNear, wordRange, type OnClash, type Word } from "../../lib/correctionModel";
import { useShortcut } from "../../lib/shortcuts";
import { useClipEditor } from "../../state/clipEditor";
import { whyNotReviewable } from "../../state/clipTranscript";
import { revealWordInLane, toggleLaneZoom } from "./laneView";
import { nudge, type StretchRun } from "./nudge";
import { seekClip, toggleClip, useClipPlayback } from "./playback";
import { wordCount } from "./speakers";
import type { ClipReviewEditor } from "./useClipReview";
import type { ClipSelection } from "./useClipSelection";

/** J/K seek to a little before the unsure word, so Space plays it in context. */
const JUMP_LEAD_S = 0.4;

type Args = {
  ed: ClipReviewEditor;
  /** The clip file's URL; `null` until it can play. */
  src: string | null;
  words: readonly Word[];
  labels: readonly string[];
  nameOf: (label: string) => string;
  selection: ClipSelection;
  /** Says what a key did, or why it did nothing. */
  setFlash: (message: string) => void;
  /** Flashes why a relabel was refused (one Speaker's words would overlap). */
  onClash: OnClash;
  reviewed: boolean;
  editable: boolean;
  close: () => void;
  /** The Clip's length: nothing is nudged past it. */
  duration: number;
  /** Opens the field of word `id` where the word was selected (Enter); `typed`: with this letter in place of its text. */
  editWord: (id: string, typed?: string) => void;
  /** Deletes words `ids` as one undo step and clears the selection (Delete / Backspace). */
  deleteSelection: (ids: string[]) => void;
};

const within = (target: EventTarget | null, selector: string) => target instanceof Element && target.closest(selector) !== null;

/** Enter on a menu entry is always the entry's, even when a word is selected. */
const onEntry = (target: EventTarget | null) => within(target, "[role=menuitem], [role=option]");

/** A letter in an open menu looks for an entry; it never opens a field below the menu. */
const inMenu = (target: EventTarget | null) => within(target, "[role=menu]");

/** The clip editor's keys (see `shortcuts.ts`): play, type over a word, zoom to words, unsure words, Speakers, nudges, edit, delete, undo, redo, review, Esc. */
export function useClipShortcuts(args: Args) {
  const { ed, src, words, labels, nameOf, selection, setFlash, onClash, reviewed, editable, close, duration, editWord, deleteSelection } = args;
  const { apply } = ed;
  const { selected, range, onRange: setRange } = selection;
  // What a letter stands for depends on these. Before the next key arrives, so none goes to the wrong place.
  useLayoutEffect(() => {
    useClipEditor.setState({ selectedWords: selected.size, editable });
    return () => useClipEditor.setState({ selectedWords: 0, editable: false });
  }, [selected.size, editable]);
  const jump = (dir: 1 | -1) => {
    // Step from the selected word, not only the playhead.
    const now = useClipPlayback.getState().t;
    const from = range ? (dir === 1 ? Math.max(now, range.a) : Math.min(now, range.a)) : now;
    const w = unsureWord(words, from, dir);
    if (!w) return setFlash("No more unsure words that way");
    seekClip(Math.max(0, w.start - JUMP_LEAD_S), w, true);
    setRange(wordRange(w));
  };

  // The one selected word may be out of the lane's view by now: playback moved on, or the view was panned.
  const editSelected = (typed?: string) => {
    const word = words.find((w) => selected.has(w.id));
    if (!word) return;
    revealWordInLane(word);
    editWord(word.id, typed);
  };

  useShortcut("clipPlayPause", toggleClip, src !== null);
  useShortcut("nextUnsure", () => jump(1), ed.doc !== null);
  useShortcut("prevUnsure", () => jump(-1), ed.doc !== null);
  useShortcut(
    "moveToSpeaker",
    (e) => {
      const label = labels[Number(e.key) - 1] as string | undefined;
      if (!label) return setFlash(`No Speaker ${e.key}`);
      if (!selected.size) return setFlash("Select words first");
      const moving = words.filter((w) => selected.has(w.id) && w.speaker !== label).length;
      if (!moving) return setFlash(`Already ${nameOf(label)}`);
      if (apply((d) => moveWords(d, [...selected], label, onClash))) setFlash(`${wordCount(moving)} → ${nameOf(label)}`);
    },
    editable,
  );
  useShortcut(
    "splitSpeaker",
    () => {
      if (!selected.size) return setFlash("Select words first");
      if (apply((d) => splitWords(d, [...selected], onClash))) setFlash(`Split ${wordCount(selected.size)} into a new Speaker`);
    },
    editable,
  );
  const stretchRun = useRef<StretchRun | undefined>(undefined);
  // Taken even with nothing to nudge, so Alt+← never navigates the webview back.
  const nudgeKey = (e: KeyboardEvent) => {
    if (!editable) return;
    const n = nudge(words, [...selected], { dir: e.key === "ArrowLeft" ? -1 : 1, big: e.shiftKey, endOnly: e.ctrlKey }, duration, stretchRun.current);
    if (!n) return;
    if ("flash" in n) return setFlash(n.flash);
    if (!apply(n.op, n.mergeKey)) return;
    stretchRun.current = n.run;
    setRange(n.range);
  };
  useShortcut("nudgeWords", nudgeKey);
  useShortcut("nudgeWordEnd", nudgeKey);
  // Unless exactly one word is selected, Enter does its usual thing. A button or link reached with the
  // keyboard keeps it even then (`shortcuts.ts` sees to that); one that was merely clicked doesn't.
  useShortcut(
    "editSelectedWord",
    (e) => {
      if (selected.size !== 1 || onEntry(e.target)) return false;
      editSelected();
    },
    editable,
  );
  useShortcut("typeOverWord", (e) => {
    if (inMenu(e.target)) return false;
    // A letter still held from the shortcut it just was (J, which selected this word) is not typed.
    if (!e.repeat) editSelected(e.key);
  });
  useShortcut("clipZoomWords", () => {
    const { t } = useClipPlayback.getState();
    const near = selected.size ? null : wordNear(words, t);
    const zoomTo = selected.size ? spanOf(words.filter((w) => selected.has(w.id))) : near;
    if (!toggleLaneZoom(zoomTo, t)) setFlash("No words to zoom to");
  });
  useShortcut(
    "deleteWords",
    () => {
      if (!selected.size) return setFlash("Select words to delete them");
      deleteSelection([...selected]);
    },
    editable,
  );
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
    const why = whyNotReviewable(ed.transcript);
    if (why) return setFlash(why);
    if (editable) void ed.setReviewed(true);
  });
  useShortcut("clipEscape", () => {
    if (range) setRange(null);
    else close();
  });
}
