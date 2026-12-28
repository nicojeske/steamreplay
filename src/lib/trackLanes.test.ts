import { describe, expect, it } from "vitest";
import { trackGain } from "./tracks";
import { trackBoost } from "./trackLanes";
import { drawnLevel } from "./waveform";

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
