import { useCallback, useState } from "react";
import {
  clashMessage,
  deleteWords,
  drawWord,
  editWord,
  insertAfter,
  insertLine,
  moveGroup,
  moveBoundary,
  moveWords,
  neighbourWord,
  nextLabel,
  planGroupMove,
  planStretch,
  rangeOf,
  shiftedRange,
  splitWords,
  stretchWords,
  typedRange,
  type Clash,
  type Doc,
  type Edge,
  type Range,
  type Turn,
  type Word,
} from "../../lib/correctionModel";
import { wordCount } from "./speakers";
import { playDropped, seekClip, useClipPlayback } from "./playback";
import type { LaneField } from "./SpeakerTracks";
import type { ClipSelection } from "./useClipSelection";
import type { ClipReviewEditor } from "./useClipReview";
import type { FieldStep } from "./WordField";

type Args = {
  ed: ClipReviewEditor;
  words: readonly Word[];
  /** The Speaker labels, one per lane row. */
  labels: readonly string[];
  nameOf: (label: string) => string;
  /** The Clip's length: nothing is moved past it. */
  duration: number;
  /** Says what an edit did, or why it did nothing. */
  setFlash: (message: string) => void;
  selection: ClipSelection;
};

/**
 * What the clip editor's transcript and Speaker tracks do to the words: every edit is one undo step, says
 * what it did (or why not) and moves the selection and the playhead like Fireshare's editor. Also
 * holds the lane's floating text field.
 */
export function useLaneEditing({ ed, words, labels, nameOf, duration, setFlash, selection }: Args) {
  const { apply, doc } = ed;
  const { onRange, onSelectWord } = selection;
  /** A relabel refused because one Speaker's words would overlap: says which and where. */
  const onClash = useCallback((c: Clash) => setFlash(clashMessage(c, nameOf)), [setFlash, nameOf]);
  // An edit by typing (`edited`: the word typed over) selects exactly the words typed, which it returns; `null`: nothing changed or was typed.
  const applyTyped = useCallback(
    (op: (doc: Doc) => Doc, { edited, inTranscript }: { edited?: string; inTranscript: boolean }): Range | null => {
      let typed = null as Range | null;
      const changed = apply((d) => {
        const next = op(d);
        typed = typedRange(d, next, edited);
        return next;
      });
      if (!changed) return null;
      onRange(typed, inTranscript);
      return typed;
    },
    [apply, onRange],
  );
  // The playhead, as it is now, can show where the typed words end.
  const typeOver = useCallback(
    (id: string, text: string, inTranscript: boolean) =>
      applyTyped((d) => editWord(d, id, text, duration, useClipPlayback.getState().t), { edited: id, inTranscript }),
    [applyTyped, duration],
  );
  const onEdit = useCallback((id: string, text: string) => void typeOver(id, text, true), [typeOver]);
  // A new line: label `null` is a new Speaker. Its words are `added`, so the lane marks them.
  const onInsertLine = useCallback(
    (label: string | null, text: string, from: number) => {
      const line = applyTyped((d) => insertLine(d, label ?? nextLabel(d), text, from, duration), { inTranscript: true });
      if (line) seekClip(line.a);
    },
    [applyTyped, duration],
  );
  const onDeleteLine = useCallback((ids: string[]) => void apply((d) => deleteWords(d, ids)), [apply]);
  // Words `ids` to Speaker `label` (`null`: a new one), as one undo step; says what moved, or why not.
  const moveIds = useCallback(
    (ids: string[], label: string | null) => {
      if (label !== null && !words.some((w) => ids.includes(w.id) && w.speaker !== label)) return setFlash(`Already ${nameOf(label)}`);
      if (apply((d) => (label === null ? splitWords(d, ids, onClash) : moveWords(d, ids, label, onClash)))) {
        setFlash(`${wordCount(ids.length)} → ${label === null ? "a new Speaker" : nameOf(label)}`);
      }
    },
    [apply, words, nameOf, onClash, setFlash],
  );
  const onMoveTurn = useCallback((tu: Turn, label: string | null) => moveIds(tu.words.map((w) => w.id), label), [moveIds]);
  // Drags the `edge` of words `ids` to `t`, clamped, as one undo step: one word is retimed, several
  // stretch together. They become the selection and their new span plays once (`playDropped`). A
  // drop that changes nothing selects a single word and seeks, like a click.
  const onRetime = useCallback(
    (ids: string[], edge: Edge, t: number) => {
      const changes = planStretch(words, ids, edge, t, duration).filter((c) => ids.includes(c.id));
      if (!changes.length) {
        const one = ids.length === 1 ? words.find((u) => u.id === ids[0]) : undefined;
        if (one) onSelectWord(one);
        return;
      }
      if (!apply((d) => stretchWords(d, ids, edge, t, duration))) return;
      const range = rangeOf(changes);
      onRange(range);
      playDropped(range.a, range.b);
    },
    [apply, words, duration, onSelectWord, onRange],
  );
  // A block dragged freely: words `ids` move by `dt` seconds and, with `row`, to that Speaker row (one
  // past the last: a new Speaker), clamped together, as one undo step. A refused drop flashes why. The
  // moved words become the selection and their new span plays once; a drop that changes nothing
  // selects a single word and seeks, like a click.
  const onMoveWords = useCallback(
    (ids: string[], dt: number, row: number | null) => {
      if (!doc) return;
      const label = row === null ? null : (labels[row] ?? nextLabel(doc));
      let refused = false;
      const noRoom = () => {
        refused = true;
        setFlash(`No room there for ${ids.length === 1 ? "that word" : "those words"}`);
      };
      const clash = (c: Clash) => {
        refused = true;
        onClash(c);
      };
      const shift = planGroupMove(words, ids, dt, label, duration);
      if (!apply((d) => moveGroup(d, ids, dt, label, duration, { onClash: clash, onNoRoom: noRoom }))) {
        const one = ids.length === 1 ? words.find((u) => u.id === ids[0]) : undefined;
        if (!refused && one) onSelectWord(one);
        return;
      }
      const range = shiftedRange(words, ids, shift ?? 0);
      onRange(range);
      if (label !== null && words.some((u) => ids.includes(u.id) && u.speaker !== label)) setFlash(`${wordCount(ids.length)} → ${nameOf(label)}`);
      playDropped(range.a, range.b);
    },
    [doc, labels, words, duration, apply, onClash, onSelectWord, onRange, nameOf, setFlash],
  );
  // Delete / Backspace (and the lane menu): the words go as one undo step.
  const deleteSelection = useCallback(
    (ids: string[]) => {
      if (!apply((d) => deleteWords(d, ids))) return;
      setFlash(`${wordCount(ids.length)} deleted`);
      onRange(null);
    },
    [apply, setFlash, onRange],
  );
  const onBoundary = useCallback(
    (before: Turn, after: Turn, at: number) => apply((d) => moveBoundary(d, before, after, at, onClash)),
    [apply, onClash],
  );

  // The lane's floating text field: on a word (double-click, Enter, a letter), or on a word being drawn or
  // inserted after another, which only enters the doc when its text is saved: one left empty changes
  // nothing, and draw or insert plus typing are one undo step.
  const [field, setField] = useState<LaneField | null>(null);
  const editWordOnLane = useCallback((id: string, typed?: string) => setField({ kind: "word", id, typed }), []);
  const onDraw = useCallback((label: string, start: number, end: number) => setField({ kind: "draw", label, start, end }), []);
  const onFieldDone = useCallback(
    (text: string | null, step: FieldStep) => {
      const f = field;
      setField(null);
      if (!f || !doc) return;
      // The neighbour is picked before the edit, so words a save inserts are skipped.
      const to = step ? neighbourWord(words, f.kind === "word" ? f.id : f.start, step) : null;
      if (text !== null) {
        if (f.kind === "word") typeOver(f.id, text, false);
        else applyTyped((d) => (f.kind === "insert" ? insertAfter(d, f.after, text, duration) : drawWord(d, f.label, f.start, f.end, duration, text)), { inTranscript: false });
      }
      // Selected as well: what is typed after Enter is about the word edited last.
      if (to) {
        setField({ kind: "word", id: to.id });
        onSelectWord(to, false, true);
      }
    },
    [field, doc, words, applyTyped, typeOver, duration, onSelectWord],
  );

  return { onClash, onEdit, onInsertLine, onDeleteLine, moveIds, onMoveTurn, onRetime, onMoveWords, deleteSelection, onBoundary, field, setField, editWordOnLane, onDraw, onFieldDone };
}
