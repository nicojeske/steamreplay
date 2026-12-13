import { describe, expect, it } from "vitest";
import type { ExportedClip } from "../bindings";
import { MIN_MARK_PX, laneMarks, pickMark } from "./exportMarks";

const clip = (over: Partial<ExportedClip>): ExportedClip => ({
  path: "/clips/a.mp4",
  inS: 10,
  outS: 20,
  mode: "fast",
  sizeBytes: 1000,
  finishedAt: "2026-12-12T20:00:00+01:00",
  ...over,
});

describe("laneMarks", () => {
  it("has no marks without logged clips", () => {
    expect(laneMarks([])).toEqual([]);
  });

  it("makes one finished mark per logged clip at its actual in and out points", () => {
    const a = clip({ path: "/clips/a.mp4", inS: 10, outS: 20 });
    const b = clip({ path: "/clips/b.mp4", inS: 100, outS: 130.5 });
    const marks = laneMarks([a, b]);
    expect(marks.map((m) => [m.kind, m.startS, m.endS, m.clip])).toEqual([
      ["finished", 10, 20, a],
      ["finished", 100, 130.5, b],
    ]);
  });

  it("flags a clip with a share link as shared", () => {
    const marks = laneMarks([clip({ path: "/a.mp4" }), clip({ path: "/b.mp4", fireshareUrl: "https://f.example/w/1" })]);
    expect(marks.map((m) => m.shared)).toEqual([false, true]);
  });

  it("returns overlapping clips all, even with the same range", () => {
    const marks = laneMarks([
      clip({ path: "/a.mp4", inS: 10, outS: 40 }),
      clip({ path: "/b.mp4", inS: 20, outS: 30 }),
      clip({ path: "/c.mp4", inS: 20, outS: 30 }),
    ]);
    expect(marks).toHaveLength(3);
  });
});

describe("pickMark", () => {
  const long = laneMarks([clip({ path: "/long.mp4", inS: 0, outS: 100 })])[0];
  const short = laneMarks([clip({ path: "/short.mp4", inS: 40, outS: 50 })])[0];

  it("picks nothing where there is no mark", () => {
    expect(pickMark([long, short], 500, 1)).toBeNull();
  });

  it("picks the shortest mark under the pointer", () => {
    expect(pickMark([long, short], 45, 1)).toBe(short);
    expect(pickMark([short, long], 45, 1)).toBe(short);
    expect(pickMark([long, short], 20, 1)).toBe(long);
  });

  it("keeps a short mark pickable at its minimum drawn width", () => {
    const tiny = laneMarks([clip({ path: "/tiny.mp4", inS: 60, outS: 61 })])[0];
    // At 10 s per pixel the 1 s clip is drawn MIN_MARK_PX wide, so 3 px after its start is on it.
    expect(pickMark([tiny], 60 + 3 * 10, 10)).toBe(tiny);
    expect(MIN_MARK_PX).toBeGreaterThan(3);
  });

  it("allows a 2 px tolerance around the mark", () => {
    expect(pickMark([short], 40 - 1.5, 1)).toBe(short);
    expect(pickMark([short], 50 + 2.5, 1)).toBeNull();
  });
});
