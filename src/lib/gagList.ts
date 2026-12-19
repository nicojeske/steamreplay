import type { Gag, HighlightRecord, Status } from "../bindings";
import { outerBounds } from "./suggestions";

/** How the Highlights tab orders its rows: by time, or by rank (best first). */
export type ListSort = "time" | "rank";

/** A row of the Highlights tab: a record without a running gag, or a running gag with its members. */
export type ListRow =
  | { kind: "record"; record: HighlightRecord }
  | {
      kind: "gag";
      gag: Gag;
      /** The members shown, in time order: ignored ones only when `showIgnored`. */
      members: HighlightRecord[];
      /** Members kept, and all members (ignored ones included). */
      kept: number;
      total: number;
      /** The range from the first member's start to the last one's end; null for a gag without members. */
      range: { startS: number; endS: number } | null;
    };

const STATUS_ORDER: Record<Status, number> = { suggested: 0, kept: 1, ignored: 2 };

const byStart = (a: HighlightRecord, b: HighlightRecord) => outerBounds(a).startS - outerBounds(b).startS;

/**
 * The status group of a running gag, which has no status of its own: pending while any member is
 * pending, else kept while any is kept, else ignored. A gag without members is pending, so it
 * stays in sight until the dev deletes it.
 */
export function gagStatusGroup(members: readonly HighlightRecord[]): Status {
  if (members.length === 0 || members.some((m) => m.status === "suggested")) return "suggested";
  return members.some((m) => m.status === "kept") ? "kept" : "ignored";
}

/**
 * The rows of the Highlights tab. Records of a running gag sit under its header, in time order; the
 * rest are rows of their own. Pending rows come first, then kept, then ignored (ignored only with
 * `showIgnored`), by time or by rank (time within a rank). A header is placed by its best member's
 * rank, or by its first member's start.
 */
export function arrangeHighlights(
  records: readonly HighlightRecord[],
  gags: readonly Gag[],
  sort: ListSort,
  showIgnored: boolean,
): ListRow[] {
  const byId = new Map(records.map((r) => [r.id, r]));
  const grouped = new Set<string>();
  const entries: { row: ListRow; group: Status; rank: number; startS: number }[] = [];

  for (const gag of gags) {
    const all = gag.members.flatMap((id) => byId.get(id) ?? []).sort(byStart);
    for (const m of all) grouped.add(m.id);
    const group = gagStatusGroup(all);
    if (!showIgnored && group === "ignored" && all.length > 0) continue;
    const range = all.length > 0 ? { startS: outerBounds(all[0]).startS, endS: Math.max(...all.map((m) => outerBounds(m).endS)) } : null;
    entries.push({
      row: {
        kind: "gag",
        gag,
        members: all.filter((m) => showIgnored || m.status !== "ignored"),
        kept: all.filter((m) => m.status === "kept").length,
        total: all.length,
        range,
      },
      group,
      rank: Math.max(0, ...all.map((m) => m.rank)),
      startS: range?.startS ?? 0,
    });
  }
  for (const r of records) {
    if (grouped.has(r.id) || (!showIgnored && r.status === "ignored")) continue;
    entries.push({ row: { kind: "record", record: r }, group: r.status, rank: r.rank, startS: outerBounds(r).startS });
  }

  return entries
    .sort((a, b) => STATUS_ORDER[a.group] - STATUS_ORDER[b.group] || (sort === "rank" ? b.rank - a.rank : 0) || a.startS - b.startS)
    .map((e) => e.row);
}

/** The running gag that has record `id` as a member. */
export const gagOf = (gags: readonly Gag[], id: string): Gag | undefined => gags.find((g) => g.members.includes(id));

/**
 * The running gag whose members the lane marks: the one whose header the dev clicked, else the one
 * the selected record belongs to.
 */
export function highlightedGag(gags: readonly Gag[], selectedId: string | null, selectedGagId: string | null): Gag | undefined {
  if (selectedGagId !== null) return gags.find((g) => g.id === selectedGagId);
  return selectedId === null ? undefined : gagOf(gags, selectedId);
}
