import { describe, expect, it } from "vitest";
import type { WaveformMeta } from "../bindings";
import { blocksHeight } from "./blockLayout";
import { goneSince, isThin, type SharedRow, timelineHeights, trackBoost, type TrackWave } from "./trackLanes";
import { trackGain } from "./tracks";
import { drawnLevel, WaveformTiles } from "./waveform";

const meta: WaveformMeta = { binMs: 10, levels: [{ bins: 1200, binMs: 10 }], firstChunk: 11, durationS: 12, gaps: [], peak: 0.2, referenceLevel: 0.2 };
const ready = (over: Partial<WaveformMeta> = {}): TrackWave => ({ kind: "ready", tiles: new WaveformTiles("x", { ...meta, ...over }, () => Promise.resolve([])) });

describe("goneSince", () => {
  it("is the footage trimmed after the waveform was made", () => {
    expect(goneSince(meta, { first: 11 }, 3)).toBe(0);
    expect(goneSince(meta, { first: 13 }, 3)).toBe(6);
  });

  it("is negative when more was trimmed already than the open Recording shows", () => {
    expect(goneSince(meta, { first: 10 }, 3)).toBe(-3);
  });
});

describe("isThin", () => {
  it("is a Track that is being read or silent, not one with sound or an error", () => {
    expect(isThin({ kind: "reading" })).toBe(true);
    expect(isThin(ready({ peak: 0 }))).toBe(true);
    expect(isThin(ready())).toBe(false);
    expect(isThin({ kind: "failed", message: "broken", retry: () => undefined })).toBe(false);
  });
});

const boost = (referenceLevel: number) => trackBoost({ referenceLevel });

describe("the scale of a Track's lane", () => {
  it("draws a Track's reference level as high as the lane goes", () => {
    expect(boost(0.5)).toBe(2);
    expect(boost(0.1)).toBe(10);
  });

  it("boosts a very quiet Track by 24 dB at most", () => {
    expect(boost(0.001)).toBeCloseTo(15.85, 2);
  });

  it("never draws a loud Track smaller than on the Mix's scale", () => {
    expect(boost(1)).toBe(1);
    // A decoded sound can overshoot full scale.
    expect(boost(1.2)).toBe(1);
  });

  it("boosts nothing without any sound", () => {
    expect(boost(0)).toBe(1);
  });

  it("is multiplied by the volume as preview and export do, also where a bin is cut off at the edge", () => {
    // A quiet Track: a bin at its reference level, and one far above it.
    for (const [sample, full] of [[0.1, 1], [-0.1, -1], [0.05, 0.5], [0.8, 1]]) {
      expect(drawnLevel(sample, boost(0.1), trackGain(100))).toBe(full);
      expect(drawnLevel(sample, boost(0.1), trackGain(50))).toBe(full / 4);
      expect(drawnLevel(sample, boost(0.1), trackGain(0))).toBeCloseTo(0);
    }
  });

  it("leaves a waveform without factors as it is", () => {
    expect(drawnLevel(0.3)).toBe(0.3);
    expect(drawnLevel(-1.5)).toBe(-1);
  });
});

/** Moments (62) and a lane (28) as they are with a waveform, and a thin row. */
const moments: SharedRow = { least: 62, grows: true };
const lane: SharedRow = { least: 28, grows: true };
const thin: SharedRow = { least: 18, grows: false };
/** Exports and Markers with something on them. */
const BELOW = 48;
/** The highlights' track with `rows` rows, with its line. */
const highlightsTrack = (rows: number) => blocksHeight(rows) + 1;

describe("the heights of the timeline's rows", () => {
  it("share what enough room leaves in proportion to their least heights", () => {
    // At least: Moments and four lanes 174, below them 48, one highlight 28: 250. 174 px more than that doubles the five.
    expect(timelineHeights(424, 1, [moments, lane, lane, lane, lane], BELOW)).toEqual({ highlightRows: 1, heights: [124, 56, 56, 56, 56] });
  });

  it("give highlights their rows first, and share only what those leave", () => {
    const { highlightRows, heights } = timelineHeights(500, 20, [moments, lane, lane, lane, lane], BELOW);
    expect(highlightRows).toBe(6);
    expect(heights.reduce((sum, h) => sum + h, highlightsTrack(6) + BELOW)).toBeLessThanOrEqual(500);
    expect(heights[1]).toBeGreaterThan(28);
  });

  it("put highlights in one row when there is too little, and leave every row at its least", () => {
    // 234 px, as at the default height: less than the 250 the rows take.
    expect(timelineHeights(234, 20, [moments, lane, lane, lane, lane], BELOW)).toEqual({ highlightRows: 1, heights: [62, 28, 28, 28, 28] });
    expect(timelineHeights(0, 20, [moments, lane], BELOW).heights).toEqual([62, 28]);
  });

  it("count the lanes as rows that are there when they choose the highlights' rows", () => {
    expect(timelineHeights(300, 20, [moments], BELOW).highlightRows).toBe(6);
    expect(timelineHeights(300, 20, [moments, lane, lane, lane, lane], BELOW).highlightRows).toBe(3);
  });

  it("leave thin lines thin and give their share to the others", () => {
    // At least: 62 + 2 × 28 + 2 × 18 = 154, below 48, highlights 28: 230. 59 px more: Moments 62 to each lane's 28.
    expect(timelineHeights(289, 1, [moments, lane, thin, lane, thin], BELOW).heights).toEqual([62 + 31, 28 + 14, 18, 28 + 14, 18]);
    // A hidden Moments row takes no share either.
    expect(timelineHeights(206, 1, [thin, lane, thin, lane, thin], BELOW).heights).toEqual([18, 38, 18, 38, 18]);
  });

  it("give Moments all extra room without Track lanes", () => {
    expect(timelineHeights(400, 1, [moments], BELOW).heights).toEqual([400 - 28 - BELOW]);
    expect(timelineHeights(400, 1, [thin], BELOW).heights).toEqual([18]);
  });

  it("leave a thin highlights track to what is below, which the caller counts with the rest", () => {
    expect(timelineHeights(300, null, [moments, lane], 18 + BELOW).heights).toEqual([62 + 100, 28 + 44]);
  });
});
