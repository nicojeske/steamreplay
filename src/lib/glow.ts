// The glow behind the panels: a small, blurred copy of a recording's library picture, in colours that
// text can stand on. The page only stretches it; no filter stays active.

import { type Rgb, luminance } from "./colour";

export type ShownTheme = "dark" | "light";

/** The size `glowPicture` takes a picture in. */
export const SMALL = { width: 16, height: 9 };
/** The size it returns: large enough that stretching it over a window shows no steps. */
export const GLOW = { width: 64, height: 36 };
/** Of the blur, in pixels of the small picture: a 20th of the window's width. */
const SIGMA = 0.8;

/** Laid over a grey, more colourful, and never brighter than second-line text can stand. */
const DARK = { grey: 42, share: 0.42, max: 0.055 };
/** The same over a light grey, and never darker than that text can stand. */
const LIGHT = { grey: 224, share: 0.45, min: 0.6 };

const map = (c: Rgb, f: (v: number) => number) => c.map(f) as Rgb;
const byte = (v: number) => Math.min(255, Math.max(0, v));
const greyOf = ([r, g, b]: Rgb) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

function darkTone(colour: Rgb): Rgb {
  const grey = greyOf(colour);
  let c = map(colour, (v) => DARK.grey * (1 - DARK.share) + DARK.share * byte(grey + 1.5 * (v - grey)));
  while (luminance(c) > DARK.max) c = map(c, (v) => v * 0.97);
  return map(c, Math.floor);
}

function lightTone(colour: Rgb): Rgb {
  const grey = greyOf(colour);
  // Dark pictures would only turn the ground grey: they are lifted first and keep their colour.
  let c = map(colour, (v) => LIGHT.grey * (1 - LIGHT.share) + LIGHT.share * byte(0.45 * grey + 125 + 1.7 * (v - grey)));
  while (luminance(c) < LIGHT.min) c = map(c, (v) => v + (255 - v) * 0.04);
  return map(c, Math.ceil);
}

/** For each of `to` pixels in a line, how much it takes of each of the `from` pixels below it. */
function blurWeights(from: number, to: number): number[][] {
  return Array.from({ length: to }, (_, i) => {
    const at = ((i + 0.5) * from) / to - 0.5;
    const weights = Array.from({ length: from }, (_, k) => Math.exp(-((k - at) ** 2) / (2 * SIGMA ** 2)));
    const sum = weights.reduce((a, b) => a + b);
    return weights.map((w) => w / sum);
  });
}

/**
 * The glow of a picture for a theme: RGBA of size `GLOW`, from RGBA of size `SMALL`. Blurred first and
 * toned after, so that the limits hold for every pixel.
 */
export function glowPicture(small: Uint8ClampedArray, theme: ShownTheme): Uint8ClampedArray<ArrayBuffer> {
  const tone = theme === "dark" ? darkTone : lightTone;
  const [across, down] = [blurWeights(SMALL.width, GLOW.width), blurWeights(SMALL.height, GLOW.height)];
  const out = new Uint8ClampedArray(GLOW.width * GLOW.height * 4);
  down.forEach((rows, y) =>
    across.forEach((columns, x) => {
      const mean: Rgb = [0, 0, 0];
      rows.forEach((row, sy) =>
        columns.forEach((column, sx) => {
          for (let k = 0; k < 3; k++) mean[k] += row * column * small[4 * (sy * SMALL.width + sx) + k];
        }),
      );
      out.set([...tone(mean), 255], 4 * (y * GLOW.width + x));
    }),
  );
  return out;
}
