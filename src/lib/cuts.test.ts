import { describe, expect, it } from "vitest";
import { cutSegments, gapsBetween, joinedLength, leadInto } from "./cuts";

const seg = (startS: number, endS: number) => ({ startS, endS });

describe("cutSegments", () => {
  it("splits a segment cut in its middle", () => {
    expect(cutSegments([seg(10, 40)], 20, 25)).toEqual({ kind: "cut", segments: [seg(10, 20), seg(25, 40)] });
  });

  it("takes the ends of the cut in either order", () => {
    expect(cutSegments([seg(10, 40)], 25, 20)).toEqual({ kind: "cut", segments: [seg(10, 20), seg(25, 40)] });
  });

  it("shortens a segment when the cut runs over its edge", () => {
    expect(cutSegments([seg(10, 40)], 5, 15)).toEqual({ kind: "cut", segments: [seg(15, 40)] });
    expect(cutSegments([seg(10, 40)], 35, 50)).toEqual({ kind: "cut", segments: [seg(10, 35)] });
  });

  it("shortens both neighbours when the cut runs across a gap", () => {
    expect(cutSegments([seg(10, 20), seg(30, 40)], 18, 33)).toEqual({ kind: "cut", segments: [seg(10, 18), seg(33, 40)] });
  });

  it("removes a segment the cut covers", () => {
    expect(cutSegments([seg(10, 20), seg(30, 40), seg(50, 60)], 25, 45)).toEqual({
      kind: "cut",
      segments: [seg(10, 20), seg(50, 60)],
    });
  });

  it("takes along what would be left shorter than the crossfade", () => {
    expect(cutSegments([seg(10, 40)], 10.25, 20)).toEqual({ kind: "cut", segments: [seg(20, 40)] });
    expect(cutSegments([seg(10, 40)], 20, 39.75)).toEqual({ kind: "cut", segments: [seg(10, 20)] });
  });

  it("keeps a piece exactly as long as the crossfade", () => {
    expect(cutSegments([seg(0, 40)], 0.3, 20)).toEqual({ kind: "cut", segments: [seg(0, 0.3), seg(20, 40)] });
    // 40 - 39.7 is a hair under 0.3 in floating point.
    expect(cutSegments([seg(0, 40)], 20, 39.7)).toEqual({ kind: "cut", segments: [seg(0, 20), seg(39.7, 40)] });
  });

  it("leaves short segments alone that the cut doesn't touch", () => {
    expect(cutSegments([seg(10, 10.2), seg(30, 40)], 35, 45)).toEqual({ kind: "cut", segments: [seg(10, 10.2), seg(30, 35)] });
  });

  it("refuses a cut that would leave nothing", () => {
    expect(cutSegments([seg(10, 20), seg(30, 40)], 5, 45)).toEqual({ kind: "nothingLeft" });
    expect(cutSegments([seg(10, 20)], 10.1, 19.9)).toEqual({ kind: "nothingLeft" });
  });

  it("refuses a cut that touches no segment", () => {
    for (const [a, b] of [[0, 5], [22, 28], [20, 30], [45, 50]])
      expect(cutSegments([seg(10, 20), seg(30, 40)], a, b)).toEqual({ kind: "outside" });
  });

  it("refuses a cut without length", () => {
    expect(cutSegments([seg(10, 20)], 15, 15)).toEqual({ kind: "empty" });
    // Twice the key on a paused video, whose playhead settled in between.
    expect(cutSegments([seg(10, 20)], 15, 15.01)).toEqual({ kind: "empty" });
  });
});

describe("gapsBetween", () => {
  it("is what lies between the segments", () => {
    expect(gapsBetween([seg(10, 20), seg(30, 40), seg(45, 50)])).toEqual([
      { fromS: 20, toS: 30 },
      { fromS: 40, toS: 45 },
    ]);
    expect(gapsBetween([seg(10, 20)])).toEqual([]);
  });
});

describe("leadInto", () => {
  it("is 2 s before the join a cut made", () => {
    expect(leadInto([seg(10, 20), seg(25, 40)], 20)).toBe(18);
  });

  it("doesn't go before the first segment", () => {
    expect(leadInto([seg(10, 11), seg(25, 40)], 11)).toBe(10);
  });

  it("counts the 2 s in what is played, over an earlier gap", () => {
    expect(leadInto([seg(10, 20), seg(30, 30.5), seg(35, 40)], 30.5)).toBe(18.5);
  });

  it("is the start when the cut took the beginning away", () => {
    expect(leadInto([seg(15, 40)], 10)).toBe(15);
  });

  it("is 2 s before the new end when the cut took the end away", () => {
    expect(leadInto([seg(10, 35)], 35)).toBe(33);
  });
});

describe("joinedLength", () => {
  it("is the length of the segments less 0.3 s per crossfade", () => {
    expect(joinedLength([seg(10, 20)])).toBe(10);
    expect(joinedLength([seg(10, 20), seg(30, 35), seg(40, 42)])).toBeCloseTo(16.4);
  });

  it("takes nothing off where a segment is too short to fade", () => {
    expect(joinedLength([seg(2, 2.2), seg(10.5, 12.5), seg(20, 21)])).toBeCloseTo(2.9);
  });
});
