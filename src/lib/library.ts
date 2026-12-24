import type { SessionSummary, StatusCounts } from "../bindings";
import { formatClockTime, formatRelativeDate, formatRelativeDay } from "./format";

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

/** Without case and accents. */
const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** The day of `d` in every way the search knows it: as the card shows it, in words and as 2026-12-21. */
function searchableDate(d: Date, now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  // English beside the locale's own: "Today" and "Yesterday" are English in every locale, too.
  const words = [undefined, "en-US"].flatMap((locale) =>
    (["short", "long"] as const).map((month) => d.toLocaleDateString(locale, { day: "numeric", month, year: "numeric" })),
  );
  return fold([formatRelativeDay(d, now), ...words, `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`].join(" | "));
}

/** Joins "8:21 pm" to one word, so that am and pm are part of the time. */
const joinAmPm = (text: string) => text.replace(/(:\d\d)\s+([ap]m)(?!\p{L})/giu, "$1$2");

/** The start time of `d`: as the card shows it and on a 24-hour clock, with and without a leading zero. */
function searchableTime(d: Date): string {
  const card = joinAmPm(formatClockTime(d));
  const clock = `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
  return fold([card, card.replace(/^0/, ""), clock, clock.padStart(5, "0")].join(" | "));
}

/**
 * Whether `word` is in the date or time `text`; one that begins with a digit only at the start of a
 * number. One or two digits are not looked for in the year, or "dec 20" would find all of December.
 */
function isIn(word: string, text: string): boolean {
  if (/^\d{1,2}$/.test(word)) text = text.replace(/\d{4}/g, "");
  const literal = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(/^\d/.test(word) ? `(?<!\\d)${literal}` : literal, "u").test(text);
}

/**
 * The library's search: every word of `query` is in the game's name or in the date the recording
 * started, or `query` is the app id. A word with a colon is looked for in the start time instead
 * of the date, so that "21" does not find every recording begun at 8:21. An "am" or "pm" after it
 * belongs to it.
 */
export function matchesSearch(s: SessionSummary, query: string, now = new Date()): boolean {
  if (query.trim() === s.appId) return true;
  const name = fold(s.gameName);
  const d = new Date(s.startedAt);
  const known = !Number.isNaN(d.getTime());
  const date = known ? searchableDate(d, now) : "";
  const time = known ? searchableTime(d) : "";
  return joinAmPm(fold(query))
    .split(/\s+/)
    .map((word) => word.replace(/,+$/, ""))
    .every((word) => name.includes(word) || isIn(word, word.includes(":") ? time : date));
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
