import type { ExportedClip } from "../bindings";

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

/** What the Exports lane draws. Pending marks join this union with the jobs of the queue. */
export type LaneMark = FinishedMark;

/** The marks of the Exports lane: one finished mark per logged clip, overlapping ones included. */
export function laneMarks(clips: readonly ExportedClip[]): LaneMark[] {
  return clips.map((clip) => ({
    kind: "finished",
    startS: clip.inS,
    endS: clip.outS,
    shared: !!clip.fireshareUrl,
    clip,
  }));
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
