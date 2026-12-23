// What the checks of cutting share (`ui-check-cuts.ts`, `ui-check-export-cuts.ts`): the playhead, key
// combinations, and comparing a joined clip with the recording it was cut from.

import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { CROSSFADE_S } from "../src/bindings.ts";
import { type Page, RECORDING_ID, check, runDir, until } from "./ui-driver.ts";

export type Segment = { startS: number; endS: number };
export const [CTRL, SHIFT, ESC, ENTER] = ["\uE009", "\uE008", "\uE00C", "\uE007"];

export const close = (a: number, b: number, tolerance: number) => Math.abs(a - b) <= tolerance;
const length = (segments: Segment[]) => segments.reduce((sum, s) => sum + s.endS - s.startS, 0);

/** The time the transport shows, in seconds. */
export const playhead = async (page: Page) => {
  const text = await page.js<string>(`return document.querySelector(".timecode .mono").textContent`);
  return text.split(":").reduce((t, part) => t * 60 + Number(part), 0);
};

/** True once the video stands still: paused, with no seek under way. */
const still = (page: Page) =>
  page.js<boolean>(`const v = document.querySelector(".player video"); return v.paused && !v.seeking && v.readyState > 1`);

/** Clicks the timeline (which shows the whole minute) at `t` seconds, pausing first; the time it went to. */
export async function seek(page: Page, t: number) {
  await page.key("k");
  const at = await page.js<{ x: number; y: number }>(
    `const r = document.querySelector(".timeline canvas").getBoundingClientRect();
     return { x: Math.round(r.left + r.width * arguments[0] / 60), y: Math.round(r.top + r.height - 20) }`,
    t,
  );
  await page.perform({
    type: "pointer",
    id: "mouse",
    actions: [{ type: "pointerMove", ...at }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }],
  });
  await until(`the video paused at ${t} s`, async () => (await still(page)) && close(await playhead(page), t, 0.1));
  return playhead(page);
}

export const combo = (page: Page, ...keys: string[]) =>
  page.perform({
    type: "key",
    id: "keys",
    actions: [...keys.map((value) => ({ type: "keyDown", value })), ...[...keys].reverse().map((value) => ({ type: "keyUp", value }))],
  });

/** How alike the clip at `clipS` and the recording at `recordingS` look, in dB. */
function likeness(clip: string, clipS: number, recordingS: number): number {
  const recording = join(runDir, "gamerecordings/video", RECORDING_ID.split("/")[2], "session.mpd");
  const { stderr } = spawnSync(
    "ffmpeg",
    [
      ..."-hide_banner -nostdin".split(" "),
      ...["-ss", clipS.toFixed(3), "-i", clip, "-ss", recordingS.toFixed(3), "-i", recording],
      ...["-filter_complex", "[0:v]trim=end_frame=1,format=yuv420p[a];[1:v]trim=end_frame=1,format=yuv420p[b];[a][b]psnr", "-an", "-f", "null", "-"],
    ],
    { encoding: "utf8" },
  );
  const average = /average:(\S+)/.exec(stderr)?.[1];
  if (!average) throw new Error(`no psnr: ${stderr}`);
  return average === "inf" ? Infinity : Number(average);
}

/** Checks that `clip` is `segments` of the recording joined with crossfades: its length, and the picture in the middle of each. */
export function checkClip(clip: string, segments: Segment[]) {
  const seconds = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", clip], { encoding: "utf8" }));
  const wanted = length(segments) - (segments.length - 1) * CROSSFADE_S;
  check(`the clip is ${seconds.toFixed(2)} s long, wanted ${wanted.toFixed(2)} s`, close(seconds, wanted, 0.1));
  let start = 0;
  for (const s of segments) {
    // The middle of the segment, away from the crossfades.
    const into = (s.endS - s.startS) / 2;
    // Of the frames around it and those further off, one next to it is the most alike.
    const offsets = [-30, -15, -6, -2, -1, 0, 1, 2, 6, 15, 30];
    const alike = offsets.map((frames) => likeness(clip, start + into, s.startS + into + frames / 30));
    const best = offsets[alike.indexOf(Math.max(...alike))];
    check(`the clip shows ${(s.startS + into).toFixed(2)} s of the recording (${best} frames off, ${Math.max(...alike)} dB)`, Math.abs(best) <= 1);
    start += s.endS - s.startS - CROSSFADE_S;
  }
}
