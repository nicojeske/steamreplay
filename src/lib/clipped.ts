import type { ExportedClip_Serialize as ExportedClip, HighlightRecord, Segment } from "../bindings";
import type { Job } from "../state/exports";
import type { InFlight } from "../state/highlights";
import { clipName } from "./clipName";
import { stillCutting } from "./exportMarks";
import { jobOfFile } from "./jobList";
import { joined, outerBounds } from "./suggestions";

/** What the clips of a recording are read from. */
export type ClipSources = {
  /** The recording's highlight records, of any status. */
  records: readonly HighlightRecord[];
  /** The approvals under way, of any recording. */
  approvals: readonly InFlight[];
  /** The recording's clips in the Clip ledger. They don't say which recording they are of: pass only its own. */
  logged: readonly ExportedClip[];
  /** The export queue, of any recording. */
  jobs: readonly Job[];
};

/** A clip of a recording, there or still being made: what it plays, and its name to show. */
export type RecordingClip = { name: string; segments: readonly Segment[] };

const inProgress = (name: string) => `${name} (in progress)`;

/** The file an export job has written, or `undefined` while it has none. */
function writtenFile({ status }: Job): string | undefined {
  if (status.kind === "done") return status.result?.path;
  if (status.kind === "running") return status.file;
  return status.kind === "failed" ? (status.path ?? undefined) : undefined;
}

/**
 * Every clip of recording `id`, for `clippedBy`: its kept highlights and logged clips, and the
 * approvals and exports whose clip is still being made. An approval counts until `records` has its
 * record as kept, an export that has written its file until `logged` has that file, so that no clip
 * drops out while they are read again.
 */
export function recordingClips(id: string, { records, approvals, logged, jobs }: ClipSources): RecordingClip[] {
  const kept = records.filter((r) => r.recording === id && r.status === "kept");
  const clips: RecordingClip[] = [
    ...kept.map((r) => ({ name: r.title, segments: r.segments })),
    ...logged.map((c) => ({ name: clipName({ job: jobOfFile(jobs, c.path), logged: c }), segments: c.segments })),
  ];
  for (const { recording, id: record, saved, undone } of approvals) {
    // An upload of a highlight saves nothing.
    if (recording !== id || !saved || undone || kept.some((r) => r.id === record)) continue;
    clips.push({ name: inProgress(saved.title), segments: saved.segments });
  }
  for (const job of jobs) {
    const cutting = stillCutting(job, id);
    if (cutting) {
      clips.push({ name: inProgress(clipName({ job })), segments: cutting.segments });
      continue;
    }
    const file = writtenFile(job);
    if (job.export?.sessionId !== id || !file || logged.some((c) => c.path === file)) continue;
    clips.push({ name: clipName({ job }), segments: job.export.segments });
  }
  return clips;
}

/** Lengths this close are equal: times that went through sums and JSON are not exact. */
const TOLERANCE_S = 1e-6;

/** How much of `range` is in `segments`, in seconds; neither overlaps itself. */
const overlapS = (range: readonly Segment[], segments: readonly Segment[]) =>
  range
    .flatMap((r) => segments.map((s) => Math.min(r.endS, s.endS) - Math.max(r.startS, s.startS)))
    .reduce((sum, s) => sum + Math.max(0, s), 0);

/**
 * The names of the clips that have a part of `range`, in time order, when `range` is clipped: at
 * least half of its length is in `clips`. Else `null`. `range` is a moment, or the segments of a
 * selection.
 */
export function clippedBy(range: readonly Segment[], clips: readonly RecordingClip[]): string[] | null {
  const parts = clips.filter((c) => overlapS(range, c.segments) > TOLERANCE_S);
  if (parts.length === 0) return null;
  // Joined, so that footage in two clips counts once.
  const clippedS = overlapS(range, joined(parts.flatMap((c) => c.segments)));
  const lengthS = range.reduce((sum, s) => sum + s.endS - s.startS, 0);
  if (clippedS < lengthS / 2 - TOLERANCE_S) return null;
  return parts.sort((a, b) => outerBounds(a).startS - outerBounds(b).startS).map((c) => c.name);
}

/** What the mark of a clipped moment says, with the names `clippedBy` found. */
export const clippedText = (names: readonly string[]) => `Clipped: ${names.join(", ")}`;
