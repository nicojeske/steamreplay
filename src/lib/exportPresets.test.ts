import { describe, expect, it } from "vitest";
import { MIN_VIDEO_KBPS, maxLengthS, videoKbps } from "./exportPresets";

const SIZES_MB = [1, 8, 10, 23, 25, 50, 100, 500, 4000];

describe("the longest length that fits a size", () => {
  it("is 2:45 for 10 MB", () => {
    expect(maxLengthS(10)).toBe(165);
  });

  // With the clip's audio track taken off the size (the app), and with the whole size for the picture.
  it.each([
    ["with audio", undefined],
    ["without audio", 0],
  ])("fits, and one second more doesn't, %s", (_, audioKbps) => {
    for (const mb of SIZES_MB) {
      const s = maxLengthS(mb, audioKbps);
      expect(videoKbps(mb, s, audioKbps), `${mb} MB`).toBeGreaterThanOrEqual(MIN_VIDEO_KBPS);
      expect(videoKbps(mb, s + 1, audioKbps), `${mb} MB`).toBeLessThan(MIN_VIDEO_KBPS);
    }
  });

  it("is longer without audio", () => {
    expect(maxLengthS(10, 0)).toBeGreaterThan(maxLengthS(10));
  });
});
