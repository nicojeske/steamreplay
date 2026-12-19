import { describe, expect, it } from "vitest";
import type { HighlightRecord } from "../bindings";
import { inTimeOrder, outerBounds } from "./suggestions";

const record = (id: string, segments: { startS: number; endS: number }[], status = "suggested"): HighlightRecord =>
  ({ id, segments, status }) as HighlightRecord;

describe("outerBounds", () => {
  it("is the one range of a single-segment record", () => {
    expect(outerBounds(record("a", [{ startS: 10, endS: 40 }]))).toEqual({ startS: 10, endS: 40 });
  });

  it("runs from the first segment's start to the last segment's end", () => {
    const r = record("a", [
      { startS: 4288, endS: 4318 },
      { startS: 4337, endS: 4368 },
      { startS: 4400, endS: 4410 },
    ]);
    expect(outerBounds(r)).toEqual({ startS: 4288, endS: 4410 });
  });
});

describe("inTimeOrder", () => {
  it("orders records by the start of their first segment and leaves ignored ones out", () => {
    const late = record("late", [{ startS: 300, endS: 330 }]);
    const gag = record("gag", [
      { startS: 100, endS: 120 },
      { startS: 200, endS: 210 },
    ]);
    const early = record("early", [{ startS: 10, endS: 20 }]);
    const ignored = record("ignored", [{ startS: 1, endS: 2 }], "ignored");
    expect(inTimeOrder([late, gag, ignored, early]).map((r) => r.id)).toEqual(["early", "gag", "late"]);
  });
});
