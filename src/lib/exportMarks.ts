import type { ExportModeKind, ExportedClip } from "../bindings";
import type { Job } from "../state/exports";

/** Marks are drawn at least this wide, so a short clip stays visible and clickable at any zoom. */
export const MIN_MARK_PX = 4;
/** A click this many pixels outside a mark still counts as on it. */
const PICK_TOLERANCE_PX = 2;

/** A clip that is exported and logged. */
export type FinishedMark = {
  kind: "finished";
  /** Seconds from the recording's start. */
  startS: number;
  endS: number;
  /** The clip has a Fireshare link. */
  shared: boolean;
  clip: ExportedClip;
};

/** An export of the recording that is queued or running, at the requested range. */
export type PendingMark = {
  kind: "pending";
  jobId: string;
  startS: number;
  endS: number;
  /** 0 to 1. */
  fraction: number;
  /** `null`: the default name. */
  name: string | null;
  mode: ExportModeKind;
};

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
    shared: !!clip.fireshareUrl,
    clip,
  }));
  const pending: LaneMark[] = [];
  for (const j of jobs) {
    if (!j.export || j.export.sessionId !== id) continue;
    if (j.status.kind !== "queued" && j.status.kind !== "running") continue;
    // An export-then-upload job in its upload phase has finished cutting: its clip is logged, so it is a finished mark.
    if (j.status.kind === "running" && j.status.phase === "upload") continue;
    pending.push({
      kind: "pending",
      jobId: j.jobId,
      startS: j.export.inS,
      endS: j.export.outS,
      fraction: j.status.kind === "running" ? j.status.fraction : 0,
      name: j.export.name,
      mode: j.export.mode.kind,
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
