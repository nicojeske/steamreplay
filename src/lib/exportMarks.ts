import type { ExportPreset, ExportedClip_Serialize as ExportedClip, Segment } from "../bindings";
import type { ExportSpec, Job } from "../state/exports";
import { clipName } from "./clipName";
import { formatPercent } from "./format";
import { jobOfFile } from "./jobList";
import { outerBounds } from "./suggestions";

/** What a mark is called (`clipName`), and where it is, in seconds from the recording's start: the segments the clip joins and their outer range. */
type MarkBase = { name: string; startS: number; endS: number; segments: readonly Segment[] };

/** A clip that is exported and logged. */
export type FinishedMark = MarkBase & {
  kind: "finished";
  /** The clip has a Fireshare link. */
  shared: boolean;
  clip: ExportedClip;
};

/** An export of the recording that is queued or running, at the requested range. */
export type PendingMark = MarkBase & {
  kind: "pending";
  jobId: string;
  /** 0 to 1. */
  fraction: number;
  preset: ExportPreset;
};

/**
 * What `job` asked for while its clip of recording `id` is still to be cut (queued, or running its
 * export), else `null`. An export-then-upload job in its upload phase has finished cutting.
 */
export function stillCutting(job: Job, id: string): ExportSpec | null {
  const { export: asked, status } = job;
  if (asked?.sessionId !== id) return null;
  return status.kind === "queued" || (status.kind === "running" && status.phase === "export") ? asked : null;
}

/** What the Exports track draws. */
export type LaneMark = FinishedMark | PendingMark;

/**
 * The marks of the Exports track: one finished mark per logged clip whose footage is there (overlapping ones included), then one
 * pending mark per queued or running export job of recording `id`. A done job is not pending: its logged clip takes over.
 */
export function laneMarks(id: string, clips: readonly ExportedClip[], jobs: readonly Job[] = []): LaneMark[] {
  const finished: LaneMark[] = clips.filter((c) => c.outS > 0).map((clip) => ({
    kind: "finished",
    name: clipName({ job: jobOfFile(jobs, clip.path), logged: clip }),
    startS: clip.inS,
    endS: clip.outS,
    segments: clip.segments,
    shared: !!clip.fireshareUrl,
    clip,
  }));
  const pending: LaneMark[] = [];
  for (const j of jobs) {
    // A job past its cut is logged, so it is a finished mark.
    const asked = stillCutting(j, id);
    if (!asked) continue;
    pending.push({
      kind: "pending",
      jobId: j.jobId,
      ...outerBounds(asked),
      segments: asked.segments,
      fraction: j.status.kind === "running" ? j.status.fraction : 0,
      name: clipName({ job: j }),
      preset: asked.preset,
    });
  }
  return [...finished, ...pending];
}

/** Identifies a mark across reloads of the list; a pending mark by its job id. */
export const markKey = (m: LaneMark) => (m.kind === "pending" ? `pending:${m.jobId}` : `finished:${m.clip.path}`);

/** How far an export has come, as "40%". */
export const markProgress = (m: PendingMark) => (m.fraction > 0 ? formatPercent(m.fraction) : "Queued");

/** The time an export that is done to `fraction` has reached: it runs over `segments`, not over the cuts between them. */
export function reachedS(segments: readonly Segment[], fraction: number): number {
  let left = fraction * segments.reduce((sum, s) => sum + s.endS - s.startS, 0);
  for (const { startS, endS } of segments) {
    if (left <= endS - startS) return startS + left;
    left -= endS - startS;
  }
  return segments[segments.length - 1].endS;
}
