import { describe, expect, it } from "vitest";
import { LEAD_S, loopRound, soundFrom, wavOf } from "./loopRound";

/** Two seconds of sound from second 10 of a clip; the left channel's value tells its time in the clip: (t − 10) / 2. */
const excerpt = () => {
  const pcm = new Int16Array(2 * 96_000);
  for (let i = 0; i < 96_000; i++) {
    pcm[2 * i] = Math.round((i / 96_000) * 32_767);
    pcm[2 * i + 1] = -pcm[2 * i];
  }
  return soundFrom(pcm.buffer, 10);
};
/** Where the words start in a round. */
const LEAD = 2400;
/** The seconds of the clip heard `at` seconds into the words. */
const clipTime = (round: Float32Array[], at: number) => 10 + round[0][LEAD + Math.round(at * 48_000)] * 2;
/** Whether the round is silent but for the `count` samples of the words. */
const silentAround = ([c]: Float32Array[], count: number) => c.subarray(0, LEAD).every((v) => v === 0) && c.subarray(LEAD + count).every((v) => v === 0);

describe("one round of the loop's sound", () => {
  it("is the words, from exactly their start to exactly their end, with 0.4 s of silence around", () => {
    const round = loopRound(excerpt(), { start: 11, end: 11.1 }, 1);
    expect(round.map((c) => c.length)).toEqual([24_000, 24_000]);
    expect(clipTime(round, 0.005)).toBeCloseTo(11.005, 3);
    expect(clipTime(round, 0.095)).toBeCloseTo(11.095, 3);
    expect(LEAD_S * 48_000).toBe(LEAD);
    expect(silentAround(round, 4800)).toBe(true);
    expect(round[1][LEAD + 2400]).toBeCloseTo(-round[0][LEAD + 2400], 3);
  });

  it("loses nothing to the soft edges but 2 ms", () => {
    const round = loopRound(excerpt(), { start: 11, end: 11.1 }, 1);
    expect(round[0][LEAD]).toBeLessThan(0.05);
    expect(clipTime(round, 0.0021)).toBeCloseTo(11.002, 3);
    expect(clipTime(round, 0.0978)).toBeCloseTo(11.098, 3);
  });

  it("at half the speed has twice the words and the same silence", () => {
    const round = loopRound(excerpt(), { start: 11, end: 11.1 }, 0.5);
    expect(round[0].length).toBe(9600 + 19_200);
    expect(silentAround(round, 9600)).toBe(true);
    expect(round[0][LEAD + 9000]).toBeGreaterThan(0.4);
  });

  it("is quiet where the clip has no sound any more", () => {
    const round = loopRound(excerpt(), { start: 11.95, end: 12.05 }, 1);
    expect(round[0].length).toBe(24_000);
    expect(clipTime(round, 0.04)).toBeCloseTo(11.99, 3);
    expect(silentAround(round, 2400)).toBe(true);
  });
});

describe("wavOf", () => {
  it("is a stereo WAV of 48 kHz with the round as often as asked for", () => {
    const wav = wavOf([Float32Array.of(0, 0.5, -1), Float32Array.of(0.25, 0, 1)], 2);
    const text = (at: number) => String.fromCharCode(...new Uint8Array(wav, at, 4));
    const head = new DataView(wav);
    expect([text(0), text(8), text(12), text(36)]).toEqual(["RIFF", "WAVE", "fmt ", "data"]);
    expect([head.getUint16(22, true), head.getUint32(24, true), head.getUint16(34, true), head.getUint32(40, true)]).toEqual([2, 48_000, 16, 24]);
    expect(head.getUint32(4, true)).toBe(wav.byteLength - 8);
    const round = [0, 8192, 16_384, 0, -32_768, 32_767];
    expect([...new Int16Array(wav, 44)]).toEqual([...round, ...round]);
  });
});
