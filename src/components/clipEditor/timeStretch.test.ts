import { describe, expect, it } from "vitest";
import { stretch } from "./timeStretch";

const RATE = 48_000;
/** `seconds` of a tone that rises from 400 Hz by 2000 Hz a second, so that a stretch of it tells its time. */
const chirp = (seconds: number) => Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => 0.5 * Math.sin(2 * Math.PI * (400 * (i / RATE) + 1000 * (i / RATE) ** 2)));
/** The pitch around sample `at`, by the way between the first and the last upward zero crossing in 8 ms. */
const pitch = (x: Float32Array, at: number) => {
  const crossings: number[] = [];
  for (let i = Math.max(1, at - 192); i < Math.min(x.length, at + 192); i++) if (x[i - 1] < 0 && x[i] >= 0) crossings.push(i - x[i] / (x[i] - x[i - 1]));
  return ((crossings.length - 1) / (crossings[crossings.length - 1] - crossings[0])) * RATE;
};
/** The second of the chirp that is heard at sample `at`. */
const heard = (x: Float32Array, at: number) => (pitch(x, at) - 400) / 2000;

describe("stretch", () => {
  it("leaves the sound alone at 1×", () => {
    const x = chirp(0.1);
    expect(stretch([x], 1)[0]).toEqual(x);
  });

  it.each([0.5, 0.75, 1.5, 2])("at %f× every moment is heard within 20 ms of its place, with its pitch", (rate) => {
    const x = chirp(0.3);
    const [y] = stretch([x], rate);
    expect(y.length).toBe(Math.round(x.length / rate));
    for (const part of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      expect(Math.abs(heard(y, Math.round(part * y.length)) - part * 0.3)).toBeLessThan(0.02);
    }
  });

  it.each([0.5, 2])("at %f× it starts and ends with the first and the last samples", (rate) => {
    const x = chirp(0.1);
    const [y] = stretch([x], rate);
    for (let i = 0; i < 40; i++) {
      expect(y[i]).toBeCloseTo(x[i], 1);
      expect(y[y.length - 1 - i]).toBeCloseTo(x[x.length - 1 - i], 1);
    }
  });

  it("keeps the loudness: no gaps and no doubled parts", () => {
    const x = Float32Array.from({ length: RATE / 5 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 220 * i) / RATE));
    const [y] = stretch([x], 0.5);
    for (let at = 0; at + 480 <= y.length; at += 480) {
      const loud = Math.max(...y.subarray(at, at + 480));
      expect(loud).toBeGreaterThan(0.4);
      expect(loud).toBeLessThan(0.56);
    }
  });

  it("moves both channels alike", () => {
    const x = chirp(0.2);
    const [l, r] = stretch([x, x.map((v) => v / 2)], 0.75);
    expect(r.every((v, i) => Math.abs(v - l[i] / 2) < 1e-6)).toBe(true);
  });

  it("copes with a word of 20 ms and with nothing", () => {
    expect(stretch([chirp(0.02)], 0.5)[0].length).toBe(1920);
    expect(stretch([chirp(0.02)], 2)[0].length).toBe(480);
    expect(stretch([new Float32Array(0)], 0.5)[0].length).toBe(0);
  });
});
