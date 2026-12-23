import type { SessionSummary, StatusCounts } from "../bindings";

/** A background recording shorter than this is left out of the library, unless something needs it. */
const SHORT_S = 60;

/**
 * Whether the library may leave `s` out as too short: a background recording under 1 minute that
 * is neither the open one nor has suggestions, of any status.
 */
export function isShortAndIdle(s: SessionSummary, openId: string | null, counts: StatusCounts | undefined): boolean {
  const records = counts ? counts.suggested + counts.kept + counts.ignored : 0;
  return s.kind === "background" && s.durationS < SHORT_S && s.id !== openId && records === 0;
}

/** "8 pending · 5 kept" without the zeros; `null` when there is neither. */
export function pendingKeptText(counts: StatusCounts | undefined): string | null {
  const parts = [
    counts?.suggested ? `${counts.suggested} pending` : null,
    counts?.kept ? `${counts.kept} kept` : null,
  ].filter((p) => p !== null);
  return parts.length > 0 ? parts.join(" · ") : null;
}
