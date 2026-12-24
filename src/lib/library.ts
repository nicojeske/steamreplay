import type { SessionSummary, StatusCounts } from "../bindings";
import { formatRelativeDate } from "./format";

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

/**
 * "Goblin Tunnels, Yesterday 20:15" for recording `id`. Steam deletes old recordings, and their clips
 * stay: then the id tells the app and the start, and the game's name comes from another recording of
 * it, or is left out. `null` if the id tells nothing either.
 */
export function recordingName(id: string, sessions: readonly SessionSummary[]): string | null {
  const known = sessions.find((s) => s.id === id);
  if (known) return `${known.gameName}, ${formatRelativeDate(known.startedAt)}`;
  const m = /_(\d+)_(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)(\d\d)$/.exec(id);
  if (!m) return null;
  const [, appId, y, mo, d, h, mi, s] = m;
  const game = sessions.find((x) => x.appId === appId)?.gameName;
  const start = formatRelativeDate(`${y}-${mo}-${d}T${h}:${mi}:${s}`);
  return game ? `${game}, ${start}` : start;
}
