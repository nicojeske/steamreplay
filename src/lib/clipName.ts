import type { ExportedClip_Serialize as ExportedClip, Segment } from "../bindings";
import type { Job } from "../state/exports";
import { fileName, formatRange } from "./format";
import { outerBounds } from "./suggestions";

/** What is known of a clip: its job of this session, its entry in the Clip ledger, or both. */
export type KnownClip = { job?: Job | null; logged?: ExportedClip | null };

/** What the clip plays: as its file has it, else as its job asked for it. `null` when neither says. */
function segmentsOf({ job, logged }: KnownClip): readonly Segment[] | null {
  const written = job?.status.kind === "done" ? job.status.result?.segments : null;
  return logged?.segments ?? written ?? job?.export?.segments ?? job?.clip?.segments ?? null;
}

/** The clip's range in its recording, as "3:12–3:40", or `null` when it isn't known. */
export function clipRangeText(clip: KnownClip): string | null {
  const segments = segmentsOf(clip);
  if (!segments?.length) return null;
  const { startS, endS } = outerBounds({ segments });
  return formatRange(startS, endS);
}

/**
 * What an exported or uploaded clip is called, everywhere: by the title it is being uploaded with or
 * was uploaded with, else by the name typed for its export, else by its range, and by its file only
 * when the range isn't known. `withGame`: adds the game to a range, where clips of several
 * recordings are listed together. Highlights and gag videos go by their own titles.
 */
export function clipName(clip: KnownClip, { withGame = false } = {}): string {
  const { job, logged } = clip;
  const given = job?.upload?.title || logged?.uploadTitle || logged?.name || job?.export?.name;
  if (given) return given;
  const game = job?.gameName || logged?.gameName;
  const range = clipRangeText(clip);
  if (range !== null) return withGame && game ? `${range} · ${game}` : range;
  const file = logged?.path ?? job?.path;
  return file ? fileName(file) : game || "Clip";
}
