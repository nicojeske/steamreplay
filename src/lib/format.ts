/** Seconds → `m:ss`, or `h:mm:ss` from an hour on. The one way the app writes lengths and positions. */
export function formatDuration(totalSeconds: number): string {
  const t = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const pad = (n: number) => n.toString().padStart(2, "0");
  return h === 0 ? `${m}:${pad(s)}` : `${h}:${pad(m)}:${pad(s)}`;
}

export function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

/** `2026-10-15T21:01:20` (local, no zone) → locale date and time. */
export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });
}

export function formatResolution(w: number | null, h: number | null): string {
  return w && h ? `${w}×${h}` : "unknown";
}

/** [`formatDuration`] with `decimals` fractional digits, rounded (for positions and fine ruler ticks). */
export function formatTimecode(totalSeconds: number, decimals = 0): string {
  const scale = 10 ** decimals;
  const t = Math.round(Math.max(0, totalSeconds) * scale) / scale;
  const whole = Math.floor(t);
  if (decimals === 0) return formatDuration(whole);
  return formatDuration(whole) + (t - whole).toFixed(decimals).slice(1);
}

/** Where a stretch of a recording is, as "3:12–3:40"; "trimmed" when its footage is all gone. */
export const formatRange = (startS: number, endS: number) =>
  endS <= 0 ? "trimmed" : `${formatTimecode(startS)}–${formatTimecode(endS)}`;

/** The time of day as cards write it. */
export const formatClockTime = (d: Date) => d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

/** "Today", "Yesterday", else a short locale date. */
export function formatRelativeDay(d: Date, now = new Date()): string {
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((day(now) - day(d)) / 86_400_000);
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: sameYear ? undefined : "numeric" });
}

/** "Today 21:01", "Yesterday 18:30", else a short locale date and time. Input like `formatDateTime`. */
export function formatRelativeDate(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const day = formatRelativeDay(d, now);
  const separator = day === "Today" || day === "Yesterday" ? " " : ", ";
  return `${day}${separator}${formatClockTime(d)}`;
}

/** A share of 1 as the app writes it everywhere: "40%", rounded to the nearest whole. */
export const formatPercent = (fraction: number) => `${Math.round(fraction * 100)}%`;

/** The last part of a path, Windows or Unix. */
export const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path;
