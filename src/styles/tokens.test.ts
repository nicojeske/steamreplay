import { describe, expect, test } from "vitest";
import { type Rgb, contrast } from "../lib/colour";
import { glowPicture, type ShownTheme as Theme, SMALL } from "../lib/glow";
import css from "./tokens.css?raw";

/** The declarations of the one block with this selector. */
function block(selector: string): Map<string, string> {
  const blocks = css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("}")
    .map((b) => b.split("{"))
    .filter(([s]) => s.trim() === selector);
  expect(blocks, `blocks of ${selector}`).toHaveLength(1);
  return new Map([...blocks[0][1].matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]));
}

const dark = block(":root");
const light = new Map([...dark, ...block(':root[data-theme="light"]')]);

function value(theme: Theme, token: string): string {
  const v = (theme === "dark" ? dark : light).get(token);
  if (v === undefined) throw new Error(`${token} is missing`);
  const alias = /^var\((--[\w-]+)\)$/.exec(v);
  return alias ? value(theme, alias[1]) : v;
}

function colour(theme: Theme, token: string): Rgb {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(value(theme, token));
  if (!hex) throw new Error(`${token} is no plain colour: ${value(theme, token)}`);
  return [parseInt(hex[1], 16), parseInt(hex[2], 16), parseInt(hex[3], 16)];
}

const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];

/** `top`, `share` opaque, over `below`. */
const over = (top: Rgb, share: number, below: Rgb) => top.map((v, i) => v * share + below[i] * (1 - share)) as Rgb;

test("contrast is the WCAG ratio", () => {
  expect(contrast(WHITE, BLACK)).toBeCloseTo(21);
  expect(contrast(WHITE, [0x76, 0x76, 0x76])).toBeCloseTo(4.54, 2);
});

/** Panels and what lies on them. */
const PANELS = ["--surface-1", "--surface-2", "--surface-hover"];
const KINDS = ["funny", "hype", "fail", "story", "other"];

/** Each text colour with every ground it is used on. */
const TEXT_ON: [text: string, grounds: string[]][] = [
  ["--text", ["--bg", ...PANELS, "--surface-3", "--border-strong", "--row-on", "--accent-soft", "--warn-soft", "--danger-soft"]],
  ["--muted", ["--bg", ...PANELS, "--surface-3", "--row-on", "--accent-soft"]],
  ["--faint", [...PANELS, "--row-on"]],
  ["--accent", [...PANELS, "--accent-soft"]],
  ["--success", PANELS],
  ["--warn", [...PANELS, "--row-on", "--warn-soft"]],
  ["--danger", [...PANELS, "--row-on", "--danger-soft", "--danger-soft-hover"]],
  ["--selection", [...PANELS, "--selection-soft"]],
  // A kind isn't written on a selected row: "fail" is too dark there.
  ...KINDS.map((k): [string, string[]] => [`--kind-${k}`, PANELS]),
  ["--spike", PANELS],
  ["--marker", [...PANELS, "--row-on"]],
  ["--export-mark", PANELS],
  ["--on-accent", ["--accent-fill", "--accent-fill-hover", "--window-close"]],
  ["--active-fg", ["--active-bg"]],
  ["--on-fill", [...KINDS.map((k) => `--fill-${k}`), ...Array.from({ length: 9 }, (_, i) => `--speaker-${i + 1}`), "--speaker-mic", "--speaker-new"]],
  ["--video-text", ["--video-bg"]],
  ["--video-warn", ["--video-bg"]],
];

/** How different two colours look: their distance in OKLab, where black and white are 1 apart. */
function difference(a: Rgb, b: Rgb): number {
  const lab = (c: Rgb) => {
    const [r, g, bl] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459939 * bl);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * bl);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * bl);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  };
  return Math.hypot(...lab(a).map((v, i) => v - lab(b)[i]));
}

describe("the Speakers' colours", () => {
  const speakers = [...Array.from({ length: 9 }, (_, i) => `--speaker-${i + 1}`), "--speaker-mic"];
  const tooClose = (others: string[], least: number) =>
    speakers.flatMap((s) => others.filter((o) => o !== s && difference(colour("dark", s), colour("dark", o)) < least).map((o) => `${s} and ${o}`));

  test("can be told from each other", () => {
    expect(tooClose(speakers, 0.06)).toEqual([]);
  });
  test("can be told from blue, teal, amber, white and the grey of a Speaker about to be made", () => {
    expect(tooClose(["--accent", "--selection", "--warn", "--playhead", "--speaker-new"], 0.07)).toEqual([]);
  });
});

/** The strongest pictures a recording could have. */
const PICTURES: Record<string, Rgb> = {
  white: WHITE,
  black: BLACK,
  yellow: [255, 255, 0],
  cyan: [0, 255, 255],
  red: [255, 0, 0],
  green: [0, 255, 0],
  blue: [0, 0, 255],
  violet: [255, 0, 255],
};

describe.each<Theme>(["dark", "light"])("%s: text can be read", (theme) => {
  test.each(TEXT_ON)("%s", (text, grounds) => {
    const low = grounds
      .map((ground) => ({ ground, ratio: contrast(colour(theme, text), colour(theme, ground)) }))
      .filter(({ ratio }) => ratio < 4.5);
    expect(low).toEqual([]);
  });

  test.each(["--text", "--muted", "--warn", "--success", "--pop-danger"])("%s on a popover, whatever lies behind it", (text) => {
    const share = parseFloat(value(theme, "--pop-share")) / 100;
    for (const behind of [WHITE, BLACK]) {
      expect(contrast(colour(theme, text), over(colour(theme, "--pop"), share, behind))).toBeGreaterThanOrEqual(4.5);
    }
  });

  test.each(KINDS)("the title in the frame of a kept %s block", (kind) => {
    const share = parseFloat(value(theme, "--fill-rest")) / 100;
    expect(contrast(colour(theme, "--on-fill"), over(colour(theme, `--fill-${kind}`), share, colour(theme, "--surface-1")))).toBeGreaterThanOrEqual(4.5);
  });

  test.each(KINDS)("the title on a pending %s block", (kind) => {
    expect(contrast(colour(theme, "--text"), over(colour(theme, `--kind-${kind}`), 0.22, colour(theme, "--surface-1")))).toBeGreaterThanOrEqual(4.5);
  });

  test.each(Object.entries(PICTURES))("on the ground and on panels over a %s picture", (_, picture) => {
    const share = parseFloat(value(theme, "--panel-share")) / 100;
    const small = new Uint8ClampedArray(Array.from({ length: SMALL.width * SMALL.height }, () => [...picture, 255]).flat());
    const [r, g, b] = glowPicture(small, theme);
    const ground: Rgb = [r, g, b];
    const panel = over(colour(theme, "--surface-1"), share, ground);
    const onPanels = TEXT_ON.filter(([, grounds]) => grounds.includes("--surface-1")).map(([text]) => [text, panel] as const);
    const low = [["--text", ground] as const, ["--muted", ground] as const, ...onPanels]
      .map(([text, on]) => ({ text, on, ratio: contrast(colour(theme, text), on) }))
      .filter(({ ratio }) => ratio < 4.5);
    expect(low).toEqual([]);
  });
});
