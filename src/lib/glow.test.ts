import { expect, test } from "vitest";
import { type Rgb, luminance } from "./colour";
import { GLOW, glowPicture, type ShownTheme, SMALL } from "./glow";

/** A small picture with the colour that `at` gives for each place, 0–1 in both directions. */
const picture = (at: (x: number, y: number) => Rgb) =>
  new Uint8ClampedArray(
    Array.from({ length: SMALL.width * SMALL.height }, (_, i) => [
      ...at((i % SMALL.width) / (SMALL.width - 1), Math.floor(i / SMALL.width) / (SMALL.height - 1)),
      255,
    ]).flat(),
  );

const colours = (picture: Uint8ClampedArray, theme: ShownTheme) => {
  const d = glowPicture(picture, theme);
  expect(d).toHaveLength(GLOW.width * GLOW.height * 4);
  return Array.from({ length: d.length / 4 }, (_, i): Rgb => [d[4 * i], d[4 * i + 1], d[4 * i + 2]]);
};

/** Neighbours as different as can be. */
const checkered = picture((x, y) => ((Math.round(x * 15) + Math.round(y * 8)) % 2 ? [255, 255, 0] : [0, 0, 255]));
const PICTURES = { white: picture(() => [255, 255, 255]), black: picture(() => [0, 0, 0]), checkered };

test.each(Object.entries(PICTURES))("a %s picture is capped in dark and raised in light", (_, p) => {
  expect(Math.max(...colours(p, "dark").map(luminance))).toBeLessThanOrEqual(0.055);
  expect(Math.min(...colours(p, "light").map(luminance))).toBeGreaterThanOrEqual(0.6);
});

test.each<ShownTheme>(["dark", "light"])("%s keeps the picture's colours where they are", (theme) => {
  const d = colours(picture((x) => (x < 0.5 ? [200, 40, 30] : [30, 60, 200])), theme);
  const [left, right] = [d[0], d[GLOW.width - 1]];
  expect(left[0]).toBeGreaterThan(left[2] + 10);
  expect(right[2]).toBeGreaterThan(right[0] + 10);
});

test("a hard edge in the picture is soft in the glow", () => {
  const row = colours(picture((x) => (x < 0.5 ? [0, 0, 0] : [90, 90, 90])), "dark").slice(0, GLOW.width);
  const steps = row.slice(1).map((c, i) => Math.abs(c[0] - row[i][0]));
  expect(Math.max(...steps)).toBeLessThanOrEqual(Math.abs(row[row.length - 1][0] - row[0][0]) / 5);
});

test("every pixel is opaque", () => {
  expect(glowPicture(PICTURES.black, "dark").filter((_, i) => i % 4 === 3).every((a) => a === 255)).toBe(true);
});
