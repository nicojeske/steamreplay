// What the checks of cutting and of clips share: seeking, exporting, approving, seeding a suggestion, the export log, and comparing a joined clip with the recording it was cut from.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CROSSFADE_S } from "../src/bindings.ts";
import { type Page, bin, check, combo, CTRL, dataDir, ENTER, profile, RECORDING_ID, runDir, until } from "./ui-driver.ts";
import { focusedTitle, highlightRow, highlightRowByTitle, playheadSeconds, trackPoint, videoStandsStill, waveformPoint } from "./ui-finders.ts";

export type Segment = { startS: number; endS: number };
type Logged = { path: string; inS: number; outS: number; segments: Segment[]; fireshareUrl?: string };

export const close = (a: number, b: number, tolerance: number) => Math.abs(a - b) <= tolerance;
/** How long `segments` are when they are joined with crossfades. */
export const joinedS = (segments: Segment[]) => segments.reduce((sum, s) => sum + s.endS - s.startS, 0) - (segments.length - 1) * CROSSFADE_S;

/** The recording's export log as it is on disk now. */
export function ledger(): Logged[] {
  const file = join(dataDir, "exports", `${RECORDING_ID.replaceAll("/", "__")}.exports.json`);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { clips: Logged[] }).clips : [];
}

/** Clicks the timeline (which shows the whole minute) at `t` seconds, pausing first; the time it went to. */
export async function seek(page: Page, t: number) {
  await page.key("k");
  const at = await waveformPoint(page, t);
  await page.perform({
    type: "pointer",
    id: "mouse",
    actions: [{ type: "pointerMove", ...at }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }],
  });
  await until(`the video paused at ${t} s`, async () => (await videoStandsStill(page)) && close(await playheadSeconds(page), t, 0.1));
  return playheadSeconds(page);
}

/**
 * Exports what is between `from` and `to`, without what is between the times of `cut`, into `exportsDir`; the path
 * of the new clip.
 */
export async function exportClip(page: Page, exportsDir: string, from: number, to: number, cut: number[] = []) {
  const clips = () => (existsSync(exportsDir) ? readdirSync(exportsDir) : []).filter((f) => f.endsWith(".mp4") && !f.endsWith(".part.mp4"));
  const before = clips();
  await seek(page, from);
  await page.key("i");
  await seek(page, to);
  await page.key("o");
  for (const t of cut) {
    await seek(page, t);
    await page.key("c");
  }
  await combo(page, CTRL, "e");
  return join(exportsDir, await until("the clip", () => clips().find((f) => !before.includes(f)), 60_000));
}

/** Approves the highlight `title` of the open Highlights tab by keys, without Fireshare: it is kept, with its clip. */
export async function approveByKeys(page: Page, title: string) {
  await page.click(highlightRow(title));
  await page.key("a");
  await until("the title field to take the focus", () => focusedTitle(page));
  await page.key(ENTER);
  await until("the highlight to be kept", async () => (await highlightRowByTitle(page, title))?.status === "kept", 60_000);
}

/** Puts one suggestion on `recording` with the CLI, as a gather run does, in the app's environment `env`. */
export function suggest(recording: string, env: NodeJS.ProcessEnv, title: string, startS: number, endS: number) {
  execFileSync(bin("steamreplay-cli"), ["highlights", "suggest", "--recording", recording, "--model", "ui-check"], {
    input: JSON.stringify([{ startS, endS, kind: "funny", title, reason: "Seeded by ui-check", rank: 3 }]),
    env: { ...process.env, ...profile, ...env },
  });
}

/** Clicks at `t` in the timeline of a recording that is `lengthS` long, paused. Where that lands isn't waited for: it can be missing footage. */
export async function clickTimeline(page: Page, t: number, lengthS: number) {
  await page.key("k");
  const at = await trackPoint(page, "Markers", t, lengthS);
  await page.perform({
    type: "pointer",
    id: "mouse",
    actions: [{ type: "pointerMove", ...at }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }],
  });
}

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
  const wanted = joinedS(segments);
  check(`the clip is ${seconds.toFixed(2)} s long, wanted ${wanted.toFixed(2)} s`, close(seconds, wanted, 0.1));
  let start = 0;
  for (const [i, s] of segments.entries()) {
    // The middle of the segment, away from the crossfades.
    const into = (s.endS - s.startS) / 2;
    // Of the frames around it and those further off, one next to it is the most alike. Seeking
    // rounds to a frame in both files, and so does a join: behind one it can be the second next.
    const near = i === 0 ? 1 : 2;
    const offsets = [-30, -15, -6, -2, -1, 0, 1, 2, 6, 15, 30];
    const alike = offsets.map((frames) => likeness(clip, start + into, s.startS + into + frames / 30));
    const best = offsets[alike.indexOf(Math.max(...alike))];
    check(`the clip shows ${(s.startS + into).toFixed(2)} s of the recording (${best} frames off, ${Math.max(...alike)} dB)`, Math.abs(best) <= near);
    start += s.endS - s.startS - CROSSFADE_S;
  }
}
