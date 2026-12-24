import type { ExportPreset, ExportedClip_Serialize as ExportedClip, Segment } from "../bindings";
import type { ExportSpec, Job } from "../state/exports";
import { outerBounds } from "./suggestions";

/** Marks are drawn at least this wide, so a short clip stays visible and clickable at any zoom. */
export const MIN_MARK_PX = 4;
/** A click this many pixels outside a mark still counts as on it. */
const PICK_TOLERANCE_PX = 2;

/** Where a mark is, in seconds from the recording's start: the segments the clip joins and their outer range. */
type MarkRange = { startS: number; endS: number; segments: readonly Segment[] };

/** A clip that is exported and logged. */
export type FinishedMark = MarkRange & {
  kind: "finished";
  /** The clip has a Fireshare link. */
  shared: boolean;
  clip: ExportedClip;
};

/** An export of the recording that is queued or running, at the requested range. */
export type PendingMark = MarkRange & {
  kind: "pending";
  jobId: string;
  /** 0 to 1. */
  fraction: number;
  /** `null`: the default name. */
  name: string | null;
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

/** What the Exports lane draws. */
export type LaneMark = FinishedMark | PendingMark;

/**
 * The marks of the Exports lane: one finished mark per logged clip (overlapping ones included), then one
 * pending mark per queued or running export job of recording `id`. A done job is not pending: its logged clip takes over.
 */
export function laneMarks(id: string, clips: readonly ExportedClip[], jobs: readonly Job[] = []): LaneMark[] {
  const finished: LaneMark[] = clips.map((clip) => ({
    kind: "finished",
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
      name: asked.name,
      preset: asked.preset,
    });
  }
  return [...finished, ...pending];
}

/**
 * The shortest mark under time `t`, where a pixel is `pxS` seconds; marks count at least
 * [`MIN_MARK_PX`] wide and a little beyond their ends, like the highlights lane.
 */
export function pickMark(marks: readonly LaneMark[], t: number, pxS: number): LaneMark | null {
  const under = marks.filter(
    (m) =>
      t >= m.startS - PICK_TOLERANCE_PX * pxS &&
      t <= Math.max(m.endS, m.startS + MIN_MARK_PX * pxS) + PICK_TOLERANCE_PX * pxS,
  );
  under.sort((a, b) => a.endS - a.startS - (b.endS - b.startS));
  return under[0] ?? null;
}
