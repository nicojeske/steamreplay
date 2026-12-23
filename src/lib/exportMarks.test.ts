import { describe, expect, it } from "vitest";
import { ORIGINAL_OPTS } from "../bindings";
import type { ExportedClip_Serialize as ExportedClip } from "../bindings";
import type { Job, JobStatus } from "../state/exports";
import { MIN_MARK_PX, laneMarks, pickMark, type FinishedMark } from "./exportMarks";

const clip = (over: Partial<ExportedClip>): ExportedClip => {
  const { inS, outS } = { inS: 10, outS: 20, ...over };
  return {
    path: "/clips/a.mp4",
    gameName: "Game",
    inS,
    outS,
    segments: [{ startS: inS, endS: outS }],
    mode: "fast",
    sizeBytes: 1000,
    finishedAt: "2026-12-12T20:00:00+01:00",
    removedFromRecent: false,
    ...over,
  };
};

const job = (status: JobStatus, over: Partial<Job> = {}, sessionId = "rec1"): Job => ({
  jobId: "j1",
  gameName: "Game",
  export: { sessionId, segments: [{ startS: 30, endS: 50 }], name: "Ace", dir: null, opts: ORIGINAL_OPTS, preset: "original" },
  path: null,
  upload: null,
  defaultTitle: "t",
  label: "Original quality",
  status,
  ...over,
});

describe("laneMarks with jobs", () => {
  it("makes a running job of this recording a pending mark at the requested range with its fraction", () => {
    const marks = laneMarks("rec1", [], [job({ kind: "running", phase: "export", fraction: 0.4 })]);
    expect(marks).toEqual([
      { kind: "pending", jobId: "j1", startS: 30, endS: 50, segments: [{ startS: 30, endS: 50 }], fraction: 0.4, name: "Ace", preset: "original" },
    ]);
  });

  it("makes a queued job pending at zero", () => {
    const marks = laneMarks("rec1", [], [job({ kind: "queued" })]);
    expect(marks.map((m) => m.kind === "pending" && m.fraction)).toEqual([0]);
  });

  it("leaves out other recordings, failed, cancelled, done and upload-only jobs", () => {
    const jobs = [
      job({ kind: "queued" }, {}, "other"),
      job({ kind: "failed", message: "x", path: null }),
      job({ kind: "cancelled" }),
      job({ kind: "done", path: "/a.mp4", result: null, upload: null }),
      job({ kind: "queued" }, { export: null, path: "/a.mp4" }),
    ];
    expect(laneMarks("rec1", [], jobs)).toEqual([]);
  });

  it("leaves out an export-then-upload job in its upload phase: its clip is already logged", () => {
    const marks = laneMarks("rec1", [clip({})], [job({ kind: "running", phase: "upload", fraction: 0.2 })]);
    expect(marks.map((m) => m.kind)).toEqual(["finished"]);
  });

  it("lists finished marks before pending ones", () => {
    const marks = laneMarks("rec1", [clip({})], [job({ kind: "queued" })]);
    expect(marks.map((m) => m.kind)).toEqual(["finished", "pending"]);
  });
});

describe("laneMarks", () => {
  it("has no marks without logged clips", () => {
    expect(laneMarks("rec1", [], [])).toEqual([]);
  });

  it("makes one finished mark per logged clip at its actual in and out points", () => {
    const a = clip({ path: "/clips/a.mp4", inS: 10, outS: 20 });
    const b = clip({ path: "/clips/b.mp4", inS: 100, outS: 130.5 });
    const marks = laneMarks("rec1", [a, b]);
    expect(marks.map((m) => [m.kind, m.startS, m.endS, (m as FinishedMark).clip])).toEqual([
      ["finished", 10, 20, a],
      ["finished", 100, 130.5, b],
    ]);
  });

  it("keeps the segments of a joined clip and of a joined export, from the first start to the last end", () => {
    const segments = [
      { startS: 10, endS: 14 },
      { startS: 20, endS: 25 },
    ];
    const queued = job({ kind: "queued" });
    const joined = { ...queued, export: queued.export && { ...queued.export, segments } };
    const marks = laneMarks("rec1", [clip({ inS: 10, outS: 25, segments })], [joined]);
    expect(marks.map((m) => [m.kind, m.startS, m.endS, m.segments])).toEqual([
      ["finished", 10, 25, segments],
      ["pending", 10, 25, segments],
    ]);
    // Its gap belongs to it.
    expect(pickMark(marks.slice(0, 1), 17, 0.1)).toBe(marks[0]);
  });

  it("flags a clip with a share link as shared", () => {
    const marks = laneMarks("rec1", [clip({ path: "/a.mp4" }), clip({ path: "/b.mp4", fireshareUrl: "https://f.example/w/1" })]);
    expect(marks.map((m) => (m as FinishedMark).shared)).toEqual([false, true]);
  });

  it("returns overlapping clips all, even with the same range", () => {
    const marks = laneMarks("rec1", [
      clip({ path: "/a.mp4", inS: 10, outS: 40 }),
      clip({ path: "/b.mp4", inS: 20, outS: 30 }),
      clip({ path: "/c.mp4", inS: 20, outS: 30 }),
    ]);
    expect(marks).toHaveLength(3);
  });
});

describe("pickMark", () => {
  const long = laneMarks("rec1", [clip({ path: "/long.mp4", inS: 0, outS: 100 })])[0];
  const short = laneMarks("rec1", [clip({ path: "/short.mp4", inS: 40, outS: 50 })])[0];

  it("picks nothing where there is no mark", () => {
    expect(pickMark([long, short], 500, 1)).toBeNull();
  });

  it("picks the shortest mark under the pointer", () => {
    expect(pickMark([long, short], 45, 1)).toBe(short);
    expect(pickMark([short, long], 45, 1)).toBe(short);
    expect(pickMark([long, short], 20, 1)).toBe(long);
  });

  it("keeps a short mark pickable at its minimum drawn width", () => {
    const tiny = laneMarks("rec1", [clip({ path: "/tiny.mp4", inS: 60, outS: 61 })])[0];
    // At 10 s per pixel the 1 s clip is drawn MIN_MARK_PX wide, so 3 px after its start is on it.
    expect(pickMark([tiny], 60 + 3 * 10, 10)).toBe(tiny);
    expect(MIN_MARK_PX).toBeGreaterThan(3);
  });

  it("allows a 2 px tolerance around the mark", () => {
    expect(pickMark([short], 40 - 1.5, 1)).toBe(short);
    expect(pickMark([short], 50 + 2.5, 1)).toBeNull();
  });
});
