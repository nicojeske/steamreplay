// What the players of a video and of Nightcap's Tracks both need of a media element.

/** How long after a pause a `play` that nothing here asked for is still the one from before it (ms). */
export const PAUSE_HOLD_MS = 1500;

/** Whether `ranges` hold `from` and reach up to `until` (s). */
export function isBuffered(ranges: TimeRanges, from: number, until: number): boolean {
  for (let i = 0; i < ranges.length; i++) if (ranges.start(i) <= from + 0.05 && ranges.end(i) >= until) return true;
  return false;
}
