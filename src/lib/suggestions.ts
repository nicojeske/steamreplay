import type { HighlightRecord, Segment } from "../bindings";

/**
 * A record's outer range: the first segment's start to the last segment's end. Everywhere the
 * frontend treats a record as one range (selection, lane mark, list order) it reads it from here.
 */
export function outerBounds(r: { segments: readonly Segment[] }): { startS: number; endS: number } {
  return { startS: r.segments[0].startS, endS: r.segments[r.segments.length - 1].endS };
}

const byTime = (a: HighlightRecord, b: HighlightRecord) => {
  const [x, y] = [outerBounds(a), outerBounds(b)];
  return x.startS - y.startS || x.endS - y.endS;
};

/** The suggestions the dev still sees (pending and kept), in time order. Ignored ones are left out, and those whose footage was trimmed. */
export function inTimeOrder(records: readonly HighlightRecord[]): HighlightRecord[] {
  return records.filter((r) => r.status !== "ignored" && outerBounds(r).endS > 0).sort(byTime);
}

/**
 * The segments an in/out selection makes of `segments`: with `active` a segment's index, that
 * segment becomes the selection; with `active` null (the whole record) the selection's ends become
 * the first segment's start and the last one's end. Segments that then overlap or touch are joined
 * into one. Null when there is no selection, an empty one, or it doesn't overlap what it would change (the
 * segment, or the first and the last segment), as approving needs it to.
 */
export function trimSegments(
  segments: readonly Segment[],
  active: number | null,
  inS: number | null,
  outS: number | null,
): Segment[] | null {
  if (inS === null || outS === null || inS === outS) return null;
  const [first, last] = active === null ? [0, segments.length - 1] : [active, active];
  if (inS >= segments[first].endS || outS <= segments[last].startS) return null;
  return joined(
    segments.map((s, i) => ({ startS: i === first ? inS : s.startS, endS: i === last ? outS : s.endS })),
  );
}

/** `segments` in time order, with those that overlap or touch joined into one. */
export function joined(segments: readonly Segment[]): Segment[] {
  const out: Segment[] = [];
  for (const s of [...segments].sort((a, b) => a.startS - b.startS)) {
    const prev = out[out.length - 1];
    if (prev && s.startS <= prev.endS) prev.endS = Math.max(prev.endS, s.endS);
    else out.push({ ...s });
  }
  return out;
}
