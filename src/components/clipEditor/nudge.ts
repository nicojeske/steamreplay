import { moveGroup, moveWord, planGroupMove, planRetime, RETIME, setEdge, type Doc, type Word } from "../../lib/correctionModel";
import type { Range } from "./SpeakersLane";

/** One Alt+arrow press: `dir` −1 is ←; `big` is Shift; `endOnly` is Ctrl (the end of one word). */
export type NudgeKey = { dir: 1 | -1; big: boolean; endOnly: boolean };

/** A nudge's step in seconds: 10 ms, 50 ms with Shift. */
const STEP_S = 0.01;
const BIG_STEP_S = 0.05;

const ms = (t: number) => Math.round(t * 1000) / 1000;

/**
 * What one Alt+arrow press does to the selected words `ids` (as Fireshare's editor keys do): one
 * word moves, or with `endOnly` only its end; several move together, clamped as a group. `op` is the
 * edit for `ed.apply`, `mergeKey` makes a run of presses one undo step, `range` is the selection
 * after it. A `flash` says why the press did nothing; null: the words are already against their
 * limit.
 */
export function nudge(
  words: readonly Word[],
  ids: readonly string[],
  range: Range | null,
  key: NudgeKey,
  duration: number,
): { flash: string } | { op: (doc: Doc) => Doc; mergeKey: string; range: Range } | null {
  const d = (key.big ? BIG_STEP_S : STEP_S) * key.dir;
  const one = ids.length === 1 ? words.find((u) => u.id === ids[0]) : undefined;
  if (ids.length === 0) return { flash: "Select words to nudge them" };
  if (key.endOnly && !one) return { flash: "Select exactly one word to nudge its end" };
  if (one) {
    const mode = key.endOnly ? RETIME.END : RETIME.MOVE;
    const t = key.endOnly ? one.end + d : one.start + d;
    const change = planRetime(words, one.id, mode, t, duration).find((c) => c.id === one.id);
    if (!change) return null;
    return {
      op: (doc) => (mode === RETIME.END ? setEdge(doc, one.id, mode, t, duration) : moveWord(doc, one.id, t, duration)),
      mergeKey: `nudge:${one.id}:${mode}`,
      range: { a: change.start, b: change.end },
    };
  }
  const shift = planGroupMove(words, ids, d, null, duration);
  if (!shift) return null;
  const moved = words.filter((u) => ids.includes(u.id));
  const from = range ?? { a: Math.min(...moved.map((u) => u.start)), b: Math.max(...moved.map((u) => u.end)) };
  return {
    op: (doc) => moveGroup(doc, ids, d, null, duration),
    mergeKey: `nudge:${[...ids].sort().join(",")}`,
    range: { a: ms(from.a + shift), b: ms(from.b + shift) },
  };
}
