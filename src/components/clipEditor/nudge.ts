import { moveGroup, moveWord, planGroupMove, planned, planRetime, planStretch, rangeOf, RETIME, setEdge, shiftedRange, stretchGroup, stretchWords, wordRange, type Doc, type Range, type Word } from "../../lib/correctionModel";

/** One Alt+arrow press: `dir` −1 is ←; `big` is Shift; `endOnly` is Ctrl (the end only). */
export type NudgeKey = { dir: 1 | -1; big: boolean; endOnly: boolean };

/** A nudge's step in seconds: 10 ms, 50 ms with Shift. */
const STEP_S = 0.01;
const BIG_STEP_S = 0.05;

/**
 * A run of stretches: the words before its first press and after its last. Each press is worked out from
 * `from`: scaling the rounded times again and again would leave the shortest words behind.
 */
export type StretchRun = { mergeKey: string; from: Word[]; to: Word[] };

type Nudge = { op: (doc: Doc) => Doc; mergeKey: string; range: Range; run?: StretchRun };

/** Why the end of several words can't be nudged. */
const NO_STRETCH = {
  "too few": "Select words to nudge their end",
  "several Speakers": "Select words of one Speaker to nudge their end",
  "word between": "Also select the words in between to nudge their end",
};

/** Moves the end of several words together (`planStretch`). `run`: the run the last press belonged to. */
function nudgeStretch(words: readonly Word[], ids: readonly string[], d: number, duration: number, run?: StretchRun): { flash: string } | Nudge | null {
  const group = stretchGroup(words, ids);
  if (typeof group === "string") return { flash: NO_STRETCH[group] };
  const { end } = group[group.length - 1];
  const mergeKey = `nudge:${[...ids].sort().join(",")}:${RETIME.END}`;
  const from = run?.mergeKey === mergeKey && run.to === words ? run.from : [...words];
  // The selected words as they were before the run, the others as they are now: a neighbour it pushed stays pushed.
  const before = new Map(from.map((w) => [w.id, w]));
  const base = words.map((w) => (ids.includes(w.id) ? before.get(w.id)! : w));
  const plan = planStretch(base, ids, RETIME.END, end + d, duration, end);
  // No plan: back where the run began.
  const to = plan.length ? planned(base, ids, plan) : base;
  const range = rangeOf(to.filter((w) => ids.includes(w.id)));
  if (range.b === end) return null;
  return {
    op: (doc) => (doc.words === words ? { ...doc, words: to } : stretchWords(doc, ids, RETIME.END, end + d, duration)),
    mergeKey,
    range,
    run: { mergeKey, from, to },
  };
}

/**
 * What one Alt+arrow press does to the selected words `ids` (as Fireshare's editor keys do): one
 * word moves, or with `endOnly` only its end; several move together, clamped as a group, or with
 * `endOnly` stretch around their start (`run`: what the press before returned as such). `op` is the
 * edit for `ed.apply`, `mergeKey` makes a run of presses one undo step, `range` is the selection
 * after it (exactly those words). A `flash` says why the press did nothing; null: the words are already against their
 * limit.
 */
export function nudge(
  words: readonly Word[],
  ids: readonly string[],
  key: NudgeKey,
  duration: number,
  run?: StretchRun,
): { flash: string } | Nudge | null {
  const d = (key.big ? BIG_STEP_S : STEP_S) * key.dir;
  const one = ids.length === 1 ? words.find((u) => u.id === ids[0]) : undefined;
  if (key.endOnly && !one) return nudgeStretch(words, ids, d, duration, run);
  if (ids.length === 0) return { flash: "Select words to nudge them" };
  if (one) {
    const mode = key.endOnly ? RETIME.END : RETIME.MOVE;
    const t = key.endOnly ? one.end + d : one.start + d;
    const change = planRetime(words, one.id, mode, t, duration).find((c) => c.id === one.id);
    if (!change) return null;
    return {
      op: (doc) => (mode === RETIME.END ? setEdge(doc, one.id, mode, t, duration) : moveWord(doc, one.id, t, duration)),
      mergeKey: `nudge:${one.id}:${mode}`,
      range: wordRange(change),
    };
  }
  const shift = planGroupMove(words, ids, d, null, duration);
  if (!shift) return null;
  return {
    op: (doc) => moveGroup(doc, ids, d, null, duration),
    mergeKey: `nudge:${[...ids].sort().join(",")}`,
    range: shiftedRange(words, ids, shift),
  };
}
