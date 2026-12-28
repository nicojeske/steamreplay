import { describe, expect, it } from "vitest";
import type { WaveformMeta } from "../bindings";
import { TILE_BINS, WaveformTiles, isSilent, type FetchBins } from "./waveform";

/** 2 s of 10 ms bins, one level. */
const meta: WaveformMeta = { binMs: 10, levels: [{ bins: 200, binMs: 10 }], firstChunk: 1, durationS: 2, gaps: [], peak: 0.2, referenceLevel: 0.2 };

/** Bin `i` is `[-i/1000, i/1000, i/1000]`. */
function ramp(start: number, count: number): number[] {
  const out: number[] = [];
  for (let i = start; i < Math.min(start + count, 200); i++) out.push(-i / 1000, i / 1000, i / 1000);
  return out;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("WaveformTiles", () => {
  it("fetches tiles through the source's fetch function and serves them once loaded", async () => {
    const calls: [number, number, number][] = [];
    const fetch: FetchBins = (level, start, count) => {
      calls.push([level, start, count]);
      return Promise.resolve(ramp(start, count));
    };
    const tiles = new WaveformTiles("clip:/x.mp4", meta, fetch);
    let changes = 0;
    tiles.subscribe(() => changes++);
    expect(calls).toEqual([[0, 0, TILE_BINS]]);
    expect(tiles.summarize(0, 0.5, 1)).toBeNull();
    await tick();
    expect(changes).toBe(1);
    // Bins 50..99.
    const s = tiles.summarize(0, 0.5, 1);
    expect(s?.min).toBeCloseTo(-0.099);
    expect(s?.max).toBeCloseTo(0.099);
    expect(calls).toHaveLength(1);
  });

  it("has nothing before its start and after its end, where footage was trimmed or added since", async () => {
    // The coarser level's only bin reaches past the end.
    const coarse = { ...meta, levels: [...meta.levels, { bins: 1, binMs: 2560 }] };
    const tiles = new WaveformTiles("x", coarse, (level, start, count) => Promise.resolve(level === 0 ? ramp(start, count) : [-0.2, 0.2, 0.2]));
    await tick();
    expect(tiles.summarize(0, 1.9, 2.1)).not.toBeNull();
    expect(tiles.summarize(0, -0.5, -0.4)).toBeNull();
    expect(tiles.summarize(0, 2, 2.1)).toBeNull();
    expect(tiles.summarize(0, -0.1, 0.1)).not.toBeNull();
  });
});

describe("isSilent", () => {
  it("is a sound that stays below -80 dBFS", () => {
    expect(isSilent({ ...meta, peak: 0 })).toBe(true);
    expect(isSilent({ ...meta, peak: 0.000099 })).toBe(true);
    expect(isSilent({ ...meta, peak: 0.0001 })).toBe(false);
    expect(isSilent({ ...meta, peak: 0.02 })).toBe(false);
  });
});
