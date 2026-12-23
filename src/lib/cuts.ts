import { CROSSFADE_S, type Segment } from "../bindings";
import type { Gap } from "../state/view";

/** Times closer than this are the same. */
const SAME_S = 1e-6;
/**
 * A shorter cut is a slip: the playhead can settle a few ms off when the video pauses or a seek
 * lands. So is a shorter rest of a selection between its end and a cut.
 */
const MIN_CUT_S = 0.05;
/** How much is played before a new join. */
const LEAD_S = 2;

/** What a cut makes of some segments, or why it is refused. */
export type Cut =
  | { kind: "cut"; segments: Segment[] }
  /** The two ends are (nearly) the same time. */
  | { kind: "empty" }
  /** It touches no segment. */
  | { kind: "outside" }
  | { kind: "nothingLeft" };

/**
 * Takes the stretch between `a` and `b` (in either order) out of `segments`, which are in time
 * order. Pieces it would leave that are shorter than the crossfade (`CROSSFADE_S`) go with it; segments it
 * doesn't touch stay as they are.
 */
export function cutSegments(segments: readonly Segment[], a: number, b: number): Cut {
  const [from, to] = [Math.min(a, b), Math.max(a, b)];
  if (to - from < MIN_CUT_S) return { kind: "empty" };
  const touched = (s: Segment) => from < s.endS && to > s.startS;
  if (!segments.some(touched)) return { kind: "outside" };
  const left = segments.flatMap((s) => {
    if (!touched(s)) return [s];
    const pieces = [
      { startS: s.startS, endS: from },
      { startS: to, endS: s.endS },
    ];
    return pieces.filter((p) => p.endS - p.startS >= CROSSFADE_S - SAME_S);
  });
  return left.length > 0 ? { kind: "cut", segments: left } : { kind: "nothingLeft" };
}

/** The gaps between `segments`, which playback of them skips. */
export const gapsBetween = (segments: readonly Segment[]): Gap[] =>
  segments.slice(1).map((s, i) => ({ fromS: segments[i].endS, toS: s.startS }));

/**
 * What `cuts` (in time order, apart from each other) leave of the selection `inS`–`outS`: a cut
 * counts as far as it is inside. The whole selection when they would leave nothing, as with both
 * ends inside one cut.
 */
export function withoutCuts(inS: number, outS: number, cuts: readonly Gap[]): Segment[] {
  const inside = cuts.filter((c) => c.toS > inS && c.fromS < outS);
  const starts = [inS, ...inside.map((c) => c.toS)];
  const ends = [...inside.map((c) => c.fromS), outS];
  const left = starts.map((startS, i) => ({ startS, endS: ends[i] })).filter((s) => s.endS - s.startS >= MIN_CUT_S);
  return left.length > 0 ? left : [{ startS: inS, endS: outS }];
}

/** How long the clip of `segments` is: a join of two that are long enough is a crossfade, which both share (`joined_duration` in `export.rs`). */
export function joinedLength(segments: readonly Segment[]): number {
  const lengths = segments.map((s) => s.endS - s.startS);
  const fades = lengths.slice(1).filter((length, i) => Math.min(length, lengths[i]) >= CROSSFADE_S).length;
  return lengths.reduce((sum, length) => sum + length, 0) - CROSSFADE_S * fades;
}

/** "1 cut", "2 cuts": the cuts between two or more segments. */
export function cutsLabel(segments: readonly Segment[]): string {
  return segments.length === 2 ? "1 cut" : `${segments.length - 1} cuts`;
}

/**
 * Where to play from to hear the join that a cut starting at `cutS` left in `segments`: 2 s of
 * them before it, gaps not counted, or their start.
 */
export function leadInto(segments: readonly Segment[], cutS: number): number {
  let lead = LEAD_S;
  for (const s of segments.filter((s) => s.endS <= cutS + SAME_S).reverse()) {
    const length = s.endS - s.startS;
    if (length >= lead) return s.endS - lead;
    lead -= length;
  }
  return segments[0].startS;
}

/** The states Undo and Redo go back and forth to, oldest and next one last. */
export type Steps<T> = { past: readonly T[]; future: readonly T[] };

export const NO_STEPS: Steps<never> = { past: [], future: [] };

/** `steps` after a new step away from the state `before`. */
export const stepTaken = <T>(steps: Steps<T>, before: T): Steps<T> => ({ past: [...steps.past, before], future: [] });

/** Undo (`-1`) or redo (`1`) from the state `now`: the state to show and the steps then; null when there is none. */
export function stepBy<T>(steps: Steps<T>, now: T, dir: -1 | 1): { state: T; steps: Steps<T> } | null {
  const { past, future } = steps;
  if (dir === -1)
    return past.length > 0 ? { state: past[past.length - 1], steps: { past: past.slice(0, -1), future: [...future, now] } } : null;
  return future.length > 0 ? { state: future[future.length - 1], steps: { past: [...past, now], future: future.slice(0, -1) } } : null;
}
