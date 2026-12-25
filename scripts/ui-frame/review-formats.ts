// Downloaded videos the player would show wrongly without an error: they play as the 720p copy, which
// changes nothing about how the next clip plays. "Always original video" keeps them, with a warning.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Part } from "../ui-check-frame.ts";
import type { FireshareMock } from "../fireshare-mock.ts";
import { type Page, check, until } from "../ui-driver.ts";
import { clipPlayer, clipVideoHeight, clipVideoShows, openReviewEntry, reviewEntry, seer, shows, tab } from "../ui-finders.ts";

const OTHERS = "From others";
const WARNING = "This player shows this video’s picture or sound wrongly";
const day = (n: number) => new Date(Date.UTC(2026, 11, n));

/** A short 180p video with these ffmpeg arguments for its picture and sound, in a container of `format`. */
function video(codecs: string, format = "mp4"): Buffer {
  const dir = mkdtempSync(join(tmpdir(), "steamreplay-formats-"));
  try {
    const file = join(dir, `video.${format}`);
    execFileSync("ffmpeg", [
      ..."-hide_banner -nostdin -v error".split(" "),
      ...["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=3"],
      ...["-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000:duration=3"],
      ...codecs.split(" "),
      file,
    ]);
    return readFileSync(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const H264 = "-c:v libx264 -preset ultrafast -pix_fmt";
/** Title, id and video; the last one plays as it is. */
const CLIPS = [
  ["Ten bit", "d1", () => video(`${H264} yuv420p10le -c:a aac`)],
  ["ProRes", "d2", () => video("-c:v prores_ks -c:a aac", "mov")],
  ["Surround", "d3", () => video(`${H264} yuv420p -c:a ac3`)],
  ["Ten bit, original", "d4", () => video(`${H264} yuv420p10le -c:a aac`)],
  ["Plain", "d5", () => video(`${H264} yuv420p -c:a aac`)],
] as const;

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  for (const [, id, make] of CLIPS) fireshare.clips.get(id)!.video = make();
  const open = async (title: string, height: number) => {
    await page.click(reviewEntry(title, OTHERS));
    await see(`"${title}" to open`, openReviewEntry(title, OTHERS));
    await until(`"${title}" to play at ${height}p`, async () => (await clipVideoShows(page)) && (await clipVideoHeight(page)) === height, 30_000);
  };

  await page.click(tab("To review"));
  for (const title of ["Ten bit", "ProRes", "Surround"]) await open(title, 720);
  await page.screenshot("copy");
  await open("Plain", 180);
  check("no warning for one that plays", !(await shows(page, clipPlayer(WARNING))));

  await page.js(`return window.__TAURI_INTERNALS__.invoke("set_preview_settings", { mode: "original", backend: null, cacheMb: 2000 })`);
  await open("Ten bit, original", 180);
  await see("why it may look wrong", clipPlayer(WARNING));
  await page.screenshot("original");
  await page.resize(960, 600);
  await page.screenshot("original, small window");
}

export default {
  fireshare: {
    clips: Object.fromEntries(CLIPS.map(([title, id], i) => [id, { title, uploader: "tim", heldAt: day(i + 1), duration: 3, game: "Portal" }])),
  },
  steps,
} satisfies Part;
