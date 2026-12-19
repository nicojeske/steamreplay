import type { HighlightRecord } from "../bindings";

/**
 * A record's outer range: the first segment's start to the last segment's end. Everywhere the
 * frontend treats a record as one range (selection, lane mark, list order) it reads it from here.
 */
export function outerBounds(r: HighlightRecord): { startS: number; endS: number } {
  return { startS: r.segments[0].startS, endS: r.segments[r.segments.length - 1].endS };
}

const byTime = (a: HighlightRecord, b: HighlightRecord) => {
  const [x, y] = [outerBounds(a), outerBounds(b)];
  return x.startS - y.startS || x.endS - y.endS;
};

/** The suggestions the dev still sees (pending and kept), in time order. Ignored ones are left out. */
export function inTimeOrder(records: readonly HighlightRecord[]): HighlightRecord[] {
  return records.filter((r) => r.status !== "ignored").sort(byTime);
}

/** The pending suggestions, in time order. */
export function pendingInTimeOrder(records: readonly HighlightRecord[]): HighlightRecord[] {
  return records.filter((r) => r.status === "suggested").sort(byTime);
}

/**
 * The pending suggestion to go on with after deciding `decided`: the next one after it in time
 * order, else the first one before it, else none.
 */
export function nextPending(records: readonly HighlightRecord[], decided: HighlightRecord): HighlightRecord | null {
  const ordered = [...records.filter((r) => r.status === "suggested" && r.id !== decided.id), decided].sort(byTime);
  const i = ordered.indexOf(decided);
  return ordered[i + 1] ?? (i > 0 ? ordered[0] : null);
}

/**
 * The record after (`dir` 1) or before (-1) `currentId` in `ordered`, stopping at the ends.
 * Without a current one (none selected, or it is no longer in the list) it is the first or the last.
 */
export function adjacent(ordered: readonly HighlightRecord[], currentId: string | null, dir: 1 | -1): HighlightRecord | null {
  if (ordered.length === 0) return null;
  const i = ordered.findIndex((r) => r.id === currentId);
  if (i < 0) return dir === 1 ? ordered[0] : ordered[ordered.length - 1];
  return ordered[Math.min(Math.max(i + dir, 0), ordered.length - 1)];
}
