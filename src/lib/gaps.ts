import type { ChunkInventory, Gap } from "../bindings";

/**
 * The gaps in a recording that its missing chunks tell, before the analysis has looked at the audio:
 * one for each run of them, in seconds of video time.
 */
export function knownGaps({ first, missing }: ChunkInventory, segmentS: number): Gap[] {
  const gaps: Gap[] = [];
  let last = NaN;
  for (const n of missing) {
    const endS = (n + 1 - first) * segmentS;
    if (n === last + 1) gaps[gaps.length - 1].endS = endS;
    else gaps.push({ startS: (n - first) * segmentS, endS });
    last = n;
  }
  return gaps;
}
