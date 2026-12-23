import { describe, expect, it } from "vitest";
import type { Gag, HighlightRecord } from "../bindings";
import {
  arrangeHighlights,
  gagOf,
  gagStatusGroup,
  highlightedGag,
  listedRecords,
  pendingAfter,
  stepPending,
  type ListRow,
} from "./gagList";

const record = (id: string, startS: number, over: Partial<HighlightRecord> = {}): HighlightRecord =>
  ({ id, segments: [{ startS, endS: startS + 20 }], status: "suggested", rank: 3, ...over }) as HighlightRecord;
const gag = (id: string, members: string[]): Gag =>
  ({ id, title: id, reason: "r", members, model: "m", createdAt: "" }) as Gag;

/** The rows as short text: a record by its id, a running gag as `[id: members]`. */
const shape = (rows: ListRow[]) =>
  rows.map((r) => (r.kind === "record" ? r.record.id : `[${r.gag.id}: ${r.members.map((m) => m.id).join(" ")}]`));

describe("a recording without running gags", () => {
  const records = [
    record("kept", 50, { status: "kept" }),
    record("late", 300),
    record("early", 100, { rank: 1 }),
    record("best", 200, { rank: 5 }),
    record("ignored", 10, { status: "ignored" }),
  ];

  it("lists pending, then kept, in time order, leaving ignored out", () => {
    expect(shape(arrangeHighlights(records, [], "time", false))).toEqual(["early", "best", "late", "kept"]);
  });

  it("lists by rank, best first, time within a rank, and shows ignored last on request", () => {
    expect(shape(arrangeHighlights(records, [], "rank", true))).toEqual(["best", "late", "early", "kept", "ignored"]);
  });
});

describe("running gags", () => {
  // g1 runs from 100 to 2000; its best member has rank 5.
  const records = [
    record("a", 100, { rank: 2 }),
    record("b", 2000, { rank: 5 }),
    record("x", 500, { rank: 4 }),
    record("y", 1000, { rank: 1 }),
    record("z", 3000, { rank: 3 }),
  ];
  const gags = [gag("g1", ["b", "a"])];

  it("puts the members under a header, in time order", () => {
    expect(shape(arrangeHighlights(records, gags, "time", false))).toEqual(["[g1: a b]", "x", "y", "z"]);
  });

  it("places the header by its first member's start in time order", () => {
    const moved = [...records, record("w", 50)];
    expect(shape(arrangeHighlights(moved, gags, "time", false))).toEqual(["w", "[g1: a b]", "x", "y", "z"]);
  });

  it("places the header by its best member's rank in rank order", () => {
    expect(shape(arrangeHighlights(records, gags, "rank", false))).toEqual(["[g1: a b]", "x", "z", "y"]);
  });

  it("sits in the pending group while any member is pending, else in kept", () => {
    const mixed = records.map((r) => (r.id === "a" ? { ...r, status: "kept" as const } : r));
    expect(shape(arrangeHighlights(mixed, gags, "time", false))).toEqual(["[g1: a b]", "x", "y", "z"]);
    const allDecided = mixed.map((r) => (r.id === "b" ? { ...r, status: "ignored" as const } : r));
    expect(shape(arrangeHighlights(allDecided, gags, "time", false))).toEqual(["x", "y", "z", "[g1: a]"]);
  });

  it("leaves ignored members out unless shown, and a gag of only ignored members with them", () => {
    const ignored = records.map((r) => (r.id === "a" ? { ...r, status: "ignored" as const } : r));
    expect(shape(arrangeHighlights(ignored, gags, "time", false))).toEqual(["[g1: b]", "x", "y", "z"]);
    const allIgnored = ignored.map((r) => (r.id === "b" ? { ...r, status: "ignored" as const } : r));
    expect(shape(arrangeHighlights(allIgnored, gags, "time", false))).toEqual(["x", "y", "z"]);
    expect(shape(arrangeHighlights(allIgnored, gags, "time", true))).toEqual(["x", "y", "z", "[g1: a b]"]);
  });

  it("counts kept and all members, ignored ones included", () => {
    const some = records.map((r) => (r.id === "a" ? { ...r, status: "kept" as const } : r.id === "b" ? { ...r, status: "ignored" as const } : r));
    const header = arrangeHighlights(some, gags, "time", false).find((r) => r.kind === "gag");
    expect(header).toMatchObject({ kind: "gag", kept: 1, total: 2 });
  });

  it("keeps a gag with no members, so it can be deleted", () => {
    expect(shape(arrangeHighlights(records, [gag("g2", [])], "time", false))[0]).toBe("[g2: ]");
  });

  it("ignores member ids that are not records", () => {
    expect(shape(arrangeHighlights(records, [gag("g2", ["a", "gone"])], "time", false))).toEqual(["[g2: a]", "x", "y", "b", "z"]);
  });
});

describe("going through the list", () => {
  // The list reads: a b x, then the kept k. In time order alone it would be a k x b.
  const records = [record("a", 100), record("k", 200, { status: "kept" }), record("x", 500), record("b", 2000)];
  const listed = listedRecords(arrangeHighlights(records, [gag("g1", ["a", "b"])], "time", false));
  const step = (from: string | null, dir: 1 | -1) => stepPending(listed, from, dir)?.id ?? null;
  const open = (id: string) => records.find((r) => r.id === id && r.status === "suggested");

  it("follows the rows as shown, a gag's members together", () => {
    expect(listed.map((r) => r.id)).toEqual(["a", "b", "x", "k"]);
    expect([step("a", 1), step("b", 1), step("x", -1)]).toEqual(["b", "x", "b"]);
  });

  it("stays at the ends", () => {
    expect([step("a", -1), step("x", 1)]).toEqual(["a", "x"]);
  });

  it("goes from a row that isn't pending to its neighbour, else to the first or the last", () => {
    expect([step("k", -1), step("k", 1), step(null, 1), step(null, -1)]).toEqual(["x", "a", "a", "x"]);
  });

  it("has nowhere to go without a pending record", () => {
    expect(stepPending(listedRecords(arrangeHighlights([records[1]], [], "time", false)), "k", 1)).toBeNull();
  });

  it("goes on after a decision with the next one in the earlier order, else from the top", () => {
    const before = listed.map((r) => r.id);
    const without = (decided: string) => (id: string) => (id === decided ? undefined : open(id));
    expect(pendingAfter(before, "b", without("b"))?.id).toBe("x");
    expect(pendingAfter(before, "x", without("x"))?.id).toBe("a");
    expect(pendingAfter(before, "a", () => undefined)).toBeNull();
  });
});

describe("gagStatusGroup", () => {
  it("is pending with a pending member, kept with a kept one, else ignored; empty is pending", () => {
    const s = (...statuses: HighlightRecord["status"][]) => statuses.map((status, i) => record(`m${i}`, i, { status }));
    expect(gagStatusGroup(s("kept", "suggested"))).toBe("suggested");
    expect(gagStatusGroup(s("ignored", "kept"))).toBe("kept");
    expect(gagStatusGroup(s("ignored"))).toBe("ignored");
    expect(gagStatusGroup([])).toBe("suggested");
  });
});

describe("the running gag shown on the lane", () => {
  const gags = [gag("g1", ["a", "b"]), gag("g2", ["c", "d"])];

  it("is the one whose header was clicked", () => {
    expect(highlightedGag(gags, "a", "g2")?.id).toBe("g2");
  });

  it("is the one the selected record belongs to otherwise", () => {
    expect(highlightedGag(gags, "d", null)?.id).toBe("g2");
  });

  it("is none for a record outside any gag or no selection", () => {
    expect(highlightedGag(gags, "x", null)).toBeUndefined();
    expect(highlightedGag(gags, null, null)).toBeUndefined();
  });

  it("finds the gag of a record", () => {
    expect(gagOf(gags, "c")?.id).toBe("g2");
    expect(gagOf(gags, "x")).toBeUndefined();
  });
});
