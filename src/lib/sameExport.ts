import type { EncodeOpts, ExportedClip_Serialize as ExportedClip, RecentEntry_Serialize as RecentEntry, Segment } from "../bindings";

/** What an export was asked to write. */
export type AskedExport = {
  /** What the clip plays, in time order. */
  segments: readonly Segment[];
  /** The name asked for, before it is made unique; `null`: the default name. */
  name: string | null;
  opts: EncodeOpts;
  /** The folder, the default one as its path. */
  dir: string;
  /** The clip holds the Tracks beside the Mix, as every new one of a recording with separate Tracks does. */
  hasTracks: boolean;
};

/** How far two times of the same segment can be apart after a round trip through the ledger's JSON. */
const SAME_TIME_S = 0.001;

/**
 * The newest clip of `logged` (in ledger order) whose file is there and that `asked` would write
 * again, or `null`. A clip logged before the ledger kept the options never is one.
 */
export function sameExport(logged: readonly RecentEntry[], asked: AskedExport): ExportedClip | null {
  const same = logged.filter(
    ({ entry, exists }) =>
      exists &&
      !!entry.opts &&
      sameRequest(
        {
          segments: entry.segments,
          name: entry.name ?? null,
          opts: entry.opts,
          dir: entry.path.slice(0, Math.max(entry.path.lastIndexOf("/"), entry.path.lastIndexOf("\\")) + 1),
          // One that had to do without the Tracks is what a new export would give: the damage is on disk.
          hasTracks: entry.sound === "tracksUnreadable" ? asked.hasTracks : entry.sound === "tracks",
        },
        asked,
      ),
  );
  return same[same.length - 1]?.entry ?? null;
}

/** True when both would write the same clip of one recording. */
export function sameRequest(a: AskedExport, b: AskedExport): boolean {
  return (
    a.name === b.name &&
    a.hasTracks === b.hasTracks &&
    sameSegments(a.segments, b.segments) &&
    sameValue(a.opts, b.opts) &&
    folderKey(a.dir) === folderKey(b.dir)
  );
}

const sameSegments = (a: readonly Segment[], b: readonly Segment[]) =>
  a.length === b.length &&
  a.every((s, i) => Math.abs(s.startS - b[i].startS) < SAME_TIME_S && Math.abs(s.endS - b[i].endS) < SAME_TIME_S);

/** Equal field by field, whatever order the fields are in. */
function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return a === b;
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].every((k) => sameValue(x[k], y[k]));
}

/**
 * A folder as one string however it is written: without doubled or trailing separators, and for a
 * Windows path with one kind of separator and in one case.
 */
function folderKey(dir: string): string {
  const windows = /^([a-z]:|\\\\)/i.test(dir);
  const path = windows ? dir.replace(/\\/g, "/").toLowerCase() : dir;
  return path.replace(/(?<!^)\/{2,}/g, "/").replace(/(?<=.)\/+$/, "");
}
