// Where a recording's video starts, and what follows when that moves.
//
// All times the app shows and keeps are video time: seconds from the first footage on disk. When the
// oldest footage of a recording is trimmed, the same moment has a smaller time. The stores keep every
// range at `videoStart` of its recording and move it with `onVideoMoved`. A range that waits elsewhere
// (in a toast's Undo, a dialog, a command under way) goes with the `offsetS` it was taken at: a
// command takes that along, and `sinceThen` says how far to move it for the stores.

import type { ExportedClip_Serialize as ExportedClip, ExportResult, HighlightRecord, Segment } from "../bindings";

/** Seconds from each recording's start to its video time 0, as last read. */
const starts = new Map<string, number>();

/** Adds `byS` to the times of `recording`. */
type Follower = (recording: string, byS: number) => void;
const followers: Follower[] = [];

/** Seconds from the start of `recording` to video time 0: the `offsetS` of the commands. 0 while it was never read. */
export const videoStart = (recording: string) => starts.get(recording) ?? 0;

/** The `offsetS` of every recording that was read, for a command that answers for all of them. */
export const videoStarts = (): Record<string, number> => Object.fromEntries(starts);

/** `follow` is called whenever the video start of a recording has moved. */
export const onVideoMoved = (follow: Follower) => void followers.push(follow);

/** `recording` was read, with `offsetS`. The stores' times follow; returns how far they moved. */
export function setVideoStart(recording: string, offsetS: number): number {
  const byS = videoStart(recording) - offsetS;
  starts.set(recording, offsetS);
  if (byS !== 0) for (const follow of followers) follow(recording, byS);
  return byS;
}

/** What to add to times taken when the video of `recording` started at `offsetS`, to get those of now. */
export const sinceThen = (recording: string, offsetS: number) => offsetS - videoStart(recording);

/** `t` moved by `byS`, to the microsecond as in the backend (`stored_ranges.rs`). */
export const moved = (t: number, byS: number) => (byS === 0 ? t : Math.round((t + byS) * 1e6) / 1e6);

export const movedSegments = (segments: readonly Segment[], byS: number): Segment[] =>
  segments.map((s) => ({ ...s, startS: moved(s.startS, byS), endS: moved(s.endS, byS) }));

/** `r`, a record or anything else with segments, moved by `byS`. */
export const movedRange = <T extends { segments: readonly Segment[] }>(r: T, byS: number): T =>
  byS === 0 ? r : { ...r, segments: movedSegments(r.segments, byS) };

export const movedRecords = (records: readonly HighlightRecord[], byS: number) => records.map((r) => movedRange(r, byS));

export const movedClip = (c: ExportedClip, byS: number): ExportedClip => ({ ...movedRange(c, byS), inS: moved(c.inS, byS), outS: moved(c.outS, byS) });

export const movedResult = (r: ExportResult, byS: number): ExportResult => ({
  ...movedRange(r, byS),
  actualInS: moved(r.actualInS, byS),
  actualOutS: moved(r.actualOutS, byS),
});

/** A range with the `offsetS` of its times, as at now. */
export function rangeNow<T extends { offsetS: number; segments: readonly Segment[] }>(recording: string, range: T): T {
  const byS = sinceThen(recording, range.offsetS);
  return byS === 0 ? range : { ...movedRange(range, byS), offsetS: videoStart(recording) };
}

/** Whether the footage of `segments` is all gone. */
export const isTrimmed = (segments: readonly Segment[]) => segments.every((s) => s.endS <= 0);

/** What is left of `segments` in the footage there is: the same array while that is all of them. */
export function onFootage(segments: readonly Segment[]): readonly Segment[] {
  if (segments.every((s) => s.startS >= 0)) return segments;
  return segments.filter((s) => s.endS > 0).map((s) => (s.startS < 0 ? { ...s, startS: 0 } : s));
}

/**
 * Said when a range is to be shown or kept whose footage is all gone. A clip that can't be exported for it says the
 * same (`TRIMMED` in `src-tauri/src/jobs/mod.rs`).
 */
export const TRIMMED = "Its footage is no longer in the recording: the oldest part was deleted to make room";
