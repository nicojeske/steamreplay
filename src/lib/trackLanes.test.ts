import { describe, expect, it } from "vitest";
import type { WaveformMeta } from "../bindings";
import { goneSince, isThin, type TrackWave } from "./trackLanes";
import { WaveformTiles } from "./waveform";

const meta: WaveformMeta = { binMs: 10, levels: [{ bins: 1200, binMs: 10 }], firstChunk: 11, durationS: 12, gaps: [], peak: 0.2 };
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
