import { describe, expect, it } from "vitest";
import { MIN_VIDEO_KBPS, maxLengthS, soundKbps, videoKbps } from "./exportPresets";

const SIZES_MB = [1, 8, 10, 23, 25, 50, 100, 500, 4000];

describe("the longest length that fits a size", () => {
  it("is 2:45 for 10 MB with one sound", () => {
    expect(maxLengthS(10, soundKbps(false))).toBe(165);
  });

  it("is 1:20 for 10 MB with Tracks", () => {
    expect(soundKbps(true)).toBe(640);
    expect(maxLengthS(10, soundKbps(true))).toBe(80);
    expect(videoKbps(10, 80, soundKbps(true))).toBeGreaterThanOrEqual(MIN_VIDEO_KBPS);
    expect(videoKbps(10, 81, soundKbps(true))).toBeLessThan(MIN_VIDEO_KBPS);
  });

  // With the clip's audio track taken off the size (the app), and with the whole size for the picture.
  it.each([
    ["with one sound", undefined],
    ["with Tracks", 640],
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
