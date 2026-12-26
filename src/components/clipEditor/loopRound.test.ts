import { describe, expect, it } from "vitest";
import { loopRound, soundFrom } from "./loopRound";

/** Two seconds of sound from second 10 of a clip; the left channel's value tells its time in the clip: (t − 10) / 2. */
const excerpt = () => {
  const pcm = new Int16Array(2 * 96_000);
  for (let i = 0; i < 96_000; i++) {
    pcm[2 * i] = Math.round((i / 96_000) * 32_767);
    pcm[2 * i + 1] = -pcm[2 * i];
  }
  return soundFrom(pcm.buffer, 10);
};
/** The seconds of the clip heard at `at` seconds of a round. */
const clipTime = (round: Float32Array[], at: number) => 10 + round[0][Math.round(at * 48_000)] * 2;

describe("one round of the loop's sound", () => {
  it("is the words, from exactly their start to exactly their end, then 0.4 s of silence", () => {
    const round = loopRound(excerpt(), { start: 11, end: 11.1 }, 1);
    expect(round.map((c) => c.length)).toEqual([24_000, 24_000]);
    expect(clipTime(round, 0.005)).toBeCloseTo(11.005, 3);
    expect(clipTime(round, 0.095)).toBeCloseTo(11.095, 3);
    expect(round[0].subarray(4800).every((v) => v === 0)).toBe(true);
    expect(round[1][2400]).toBeCloseTo(-round[0][2400], 3);
  });

  it("loses nothing to the soft edges but 2 ms", () => {
    const round = loopRound(excerpt(), { start: 11, end: 11.1 }, 1);
    expect(round[0][0]).toBeLessThan(0.05);
    expect(clipTime(round, 0.0021)).toBeCloseTo(11.002, 3);
    expect(clipTime(round, 0.0978)).toBeCloseTo(11.098, 3);
  });

  it("at half the speed has twice the words and the same silence", () => {
    const round = loopRound(excerpt(), { start: 11, end: 11.1 }, 0.5);
    expect(round[0].length).toBe(9600 + 19_200);
    expect(round[0].subarray(9600).every((v) => v === 0)).toBe(true);
    expect(round[0][9000]).toBeGreaterThan(0.4);
  });

  it("is quiet where the clip has no sound any more", () => {
    const round = loopRound(excerpt(), { start: 11.95, end: 12.05 }, 1);
    expect(round[0].length).toBe(24_000);
    expect(clipTime(round, 0.04)).toBeCloseTo(11.99, 3);
    expect(round[0].subarray(2400).every((v) => v === 0)).toBe(true);
  });
});
