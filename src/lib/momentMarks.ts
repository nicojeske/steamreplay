import { timeToPx, type LaneView } from "./laneGeometry";
import type { TrackKey } from "./tracks";
import type { WaveTint } from "./waveform";

/** While laughs are being found, loud moments cover a long recording: only this many are shown... */
const BEST = 20;
/** ...until this much or less is in sight. */
const ALL_WITHIN_S = 600;

/**
 * Which of `count` moments, the best first, the timeline colours and numbers: their indexes. All of
 * them, but only the best 20 while laughs are still being found (`finding`) and more than 10 minutes
 * are in sight. The selected one always.
 */
export function coloured(count: number, { finding, spanS, selected }: { finding: boolean; spanS: number; selected: number | null }): number[] {
  const shown = finding && spanS > ALL_WITHIN_S ? Math.min(BEST, count) : count;
  const all = Array.from({ length: shown }, (_, i) => i);
  if (selected !== null && selected >= shown && selected < count) all.push(selected);
  return all;
}

/**
 * `moments` of an analysis made before `goneS` seconds were trimmed from the start, at their places in what is left.
 * Those that went with it are dropped. `goneS` is negative for a newer analysis than the open Recording's footage.
 */
export function movedMoments<M extends { startS: number; endS: number; peakS: number }>(moments: M[], goneS: number): M[] {
  if (goneS === 0) return moments;
  return moments
    .map((m) => ({ ...m, startS: m.startS - goneS, endS: m.endS - goneS, peakS: m.peakS - goneS }))
    .filter((m) => m.endS > 0);
}

/** How strong a moment's pink is. The selected one also has a ground of its own in the Moments row (timeline.css). */
const PLAIN = { outer: 0.55, inner: 1 };
const CLIPPED = { outer: 0.25, inner: 0.45 };
const SELECTED = { outer: 1, inner: 1 };

/** The pink stretches of a waveform for the moments `shown`, the stronger ones last, so that they show where two overlap. */
export function momentTints(
  moments: readonly { startS: number; endS: number }[],
  shown: readonly number[],
  { clipped, selected }: { clipped: readonly (readonly string[] | null)[]; selected: number | null },
): WaveTint[] {
  const tint = (i: number): WaveTint => {
    const strength = i === selected ? SELECTED : clipped[i] ? CLIPPED : PLAIN;
    return { startS: moments[i].startS, endS: moments[i].endS, ...strength };
  };
  return shown.map(tint).sort((a, b) => a.outer - b.outer);
}

const NO_TINTS: readonly WaveTint[] = [];

/** Which of the moments' `tints` a Track's lane has: all on Mic and Voice while the moments are `laughs`, else none. */
export const laneTints = (track: TrackKey, laughs: boolean, tints: readonly WaveTint[]) =>
  laughs && (track === "mic" || track === "voice") ? tints : NO_TINTS;

/** Widths in the timeline's small text, rounded up, and the least room between two numbers, px. */
const DIGIT_PX = 7;
const CHECK_PX = 10;
const SPACE_PX = 3;
const BETWEEN_PX = 5;

export type MomentNumber = { index: number; x: number; label: string };

/**
 * The numbers on the waveform, in time order: a moment's rank at its start, with a check if it is
 * clipped. Where two would overlap, the better one has its number; a clipped one that loses keeps the
 * check, if that fits. The selected one goes first. Which ones fit depends on the zoom, not on what
 * is in sight, so panning doesn't change them.
 */
export function numbers(
  moments: readonly { startS: number; endS: number }[],
  shown: readonly number[],
  { view, width, clipped, selected }: { view: LaneView; width: number; clipped: readonly (readonly string[] | null)[]; selected: number | null },
): MomentNumber[] {
  const toX = (t: number) => timeToPx(view, width, t);
  const placed: (MomentNumber & { w: number })[] = [];
  const order = selected !== null && shown.includes(selected) ? [selected, ...shown.filter((i) => i !== selected)] : shown;
  for (const index of order) {
    const x = toX(moments[index].startS);
    const rank = String(index + 1);
    const number = { label: rank, w: rank.length * DIGIT_PX };
    const check = { label: "✓", w: CHECK_PX };
    const wanted = clipped[index] ? [{ label: `✓ ${rank}`, w: CHECK_PX + SPACE_PX + number.w }, check] : [number];
    const fits = wanted.find(({ w }) => placed.every((p) => x >= p.x + p.w + BETWEEN_PX || x + w + BETWEEN_PX <= p.x));
    if (fits) placed.push({ index, x, ...fits });
  }
  return placed
    .filter(({ index, x, w }) => x <= width && Math.max(x + w, toX(moments[index].endS)) >= 0)
    .sort((a, b) => a.x - b.x)
    // The number of a moment that starts before the view moves along with the edge, up to the moment's end.
    .map(({ index, x, w, label }) => ({ index, label, x: Math.max(x, Math.min(0, toX(moments[index].endS) - w)) }));
}
