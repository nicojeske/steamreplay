import { formatRelativeDate } from "./format";
import type { IpcError } from "./ipc";

export const RESET_NOTICE =
  "The correction was reset (reverted, or replaced by a forced re-run on Fireshare). The editor reloaded the current transcript; your last edit was not saved.";

/**
 * What the clip editor says after Fireshare refused a save or a revert, after its web editor's
 * `outdatedNotice`. The connected account is never named to itself: `other` is somebody else known
 * to have changed the clip, whose Correction a name of yours was written into.
 */
export function refusalNotice(
  refusal: IpcError,
  other: string | null,
  // A new transcription can also follow saves that failed for a while, so more than one edit is lost.
  outcome = refusal.kind === "transcriptOutdated" ? "your last changes were not saved" : "your last edit was not saved",
  now?: Date,
): string {
  if (refusal.kind === "correctionReset") return RESET_NOTICE;
  if (refusal.kind === "transcriptOutdated") return `This clip was transcribed again since you loaded it. The editor loaded the new transcript; ${outcome}.`;
  const { name, byYou, at } = refusal.changedBy ?? { name: null, byYou: false, at: null };
  const who = !byYou
    ? `${name ?? "Someone"} changed this clip${at ? ` (${formatRelativeDate(at, now)})` : ""}`
    : other
      ? `${other} changed this clip since you loaded it`
      : "This clip was changed since you loaded it";
  return `${who}. The editor loaded ${byYou ? "the current" : "that"} version; ${outcome}.`;
}
