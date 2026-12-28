// Nightcap's recordings beside Steam's, found through its pointer file: name, markers, playing, the
// export folder, all four Tracks in the sound of the clip, and the longest length that fits a size.
//
//   (cd src-tauri && cargo build --workspace) && node scripts/ui-check-nightcap.ts [--visible]

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { clickTimeline, close, seek } from "./ui-cutting.ts";
import { type Page, check, combo, CTRL, dataDir, ESC, finished, runDir, until, withApp, withFakeOpeners } from "./ui-driver.ts";
import {
  button,
  choosePreset,
  exportCardText,
  exportNotice,
  exportFolder,
  finishedJobTexts,
  libraryText,
  markerLabels,
  pageText,
  playheadSeconds,
  recording,
  recordingIsOpen,
  recordingIsReady,
  selectionTimes,
  settingsTab,
  settingsText,
  shows,
  tab,
  videoStandsStill,
} from "./ui-finders.ts";
import { type NightcapRecording, audioStreams, makeNightcap, pointAt, trackLevels } from "./ui-nightcap.ts";

const home = join(runDir, "home");
const nightcapRoot = join(runDir, "night cap");
const exportsDir = join(runDir, "exports");
const STEAM = "bg_70_20261226_180000";
const LONG_STEAM = "bg_70_20261226_170000";
/** Lengths of the long recordings, over what fits 10 MB. */
const LONG_STEAM_S = 180;
const LONG_S = 90;
let shortcut: NightcapRecording;
let long: NightcapRecording;

/** `seconds` of Steam's footage in `dir`, as a finished recording. */
function steamFootage(dir: string, seconds: number) {
  mkdirSync(dir, { recursive: true });
  execFileSync("ffmpeg", [
    ...`-hide_banner -nostdin -v error -f lavfi -i testsrc2=size=640x360:rate=30:duration=${seconds}`.split(" "),
    ...`-f lavfi -i sine=frequency=440:sample_rate=48000:duration=${seconds}`.split(" "),
    ..."-c:v libx264 -preset ultrafast -g 90 -keyint_min 90 -sc_threshold 0 -pix_fmt yuv420p -c:a aac -ac 2".split(" "),
    ..."-f dash -seg_duration 3 -use_template 1 -use_timeline 0 -init_seg_name init-stream$RepresentationID$.m4s".split(" "),
    ...["-media_seg_name", "chunk-stream$RepresentationID$-$Number%05d$.m4s", join(dir, "session.mpd")],
  ]);
  finished(dir);
}

/** A short and a long recording of Steam's in a fake Steam folder and the same of Nightcap's, without the folder override. */
function seed(): NodeJS.ProcessEnv {
  const steam = join(home, ".local/share/Steam");
  const videos = join(steam, "userdata/111111111/gamerecordings/video");
  mkdirSync(join(steam, "steamapps"), { recursive: true });
  writeFileSync(join(steam, "steamapps/appmanifest_70.acf"), `"AppState"\n{\n\t"appid"\t\t"70"\n\t"name"\t\t"Goblin Tunnels"\n}\n`);
  steamFootage(join(videos, STEAM), 60);
  steamFootage(join(videos, LONG_STEAM), LONG_STEAM_S);
  const markers = [{ timeMs: 6_000 }, { timeMs: 33_000 }, { timeMs: 45_000, achievement: "First Win" }];
  // Trimmed already, so its video starts 30 s into the Recording and the first marker is gone.
  shortcut = makeNightcap(nightcapRoot, { appid: 3_111_222_333, game: "My Shortcut", firstChunk: 11, chunks: 20, markers: markers.slice(1) });
  // A small picture: NVENC, where the machine has it, can't bring the test pattern at 720p down to what fits.
  long = makeNightcap(nightcapRoot, { appid: 4_000_002, game: "Long Night", start: "2026-12-26T17:00:00Z", chunks: LONG_S / 3, width: 320, height: 180 });
  pointAt(nightcapRoot);
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ exportDirOverride: exportsDir }));
  return { HOME: home, PATH: withFakeOpeners() };
}

async function steps(page: Page) {
  const id = `nightcap/bg/${basename(shortcut.dir)}`;
  await until("the recordings", () => shows(page, recording(id)), 30_000);
  check("it has the name that Nightcap knows", (await libraryText(page)).includes("My Shortcut"));
  check("a recording of Steam's is listed beside it", (await libraryText(page)).includes("Goblin Tunnels"));
  await page.screenshot("library");

  await page.click(recording(id));
  await until("the recording", () => recordingIsReady(page), 30_000);
  const markers = await markerLabels(page);
  check(`its markers are where they are in the footage on disk: ${markers.join("; ")}`, markers.length === 2 && markers[0].endsWith("0:03") && /First Win.*0:15/.test(markers[1]));

  await seek(page, 5);
  const from = await playheadSeconds(page);
  await page.key(" ");
  await until("the video to play", async () => (await playheadSeconds(page)) > from + 1.5);
  await page.key("k");
  await until("the video to stop", () => videoStandsStill(page));
  await page.screenshot("played");
  console.log("ok  it plays");

  await page.click(tab("Info"));
  const info = await until("the Info tab", async () => /Recorded by\s*Nightcap/.test(await pageText(page)));
  check("Info says that Nightcap recorded it", info);
  await page.screenshot("info");
  await page.click(tab("Export"));

  await seek(page, 10);
  await page.key("i");
  await seek(page, 16);
  await page.key("o");
  const [start, end] = await selectionTimes(page);
  check(`the selection ${start}–${end}`, (await exportCardText(page)) !== "" && close(Number(end.split(":")[1]) - Number(start.split(":")[1]), 6, 0.2));
  await combo(page, CTRL, "e");
  await until("the clip", async () => (await finishedJobTexts(page)).length === 1, 60_000);
  const files = existsSync(exportsDir) ? readdirSync(exportsDir).filter((f) => f.endsWith(".mp4")) : [];
  check(`the clip is in the export folder of the settings: ${files.join()}`, files.length === 1 && files[0].startsWith("My_Shortcut"));
  const levels = trackLevels(join(exportsDir, files[0]));
  check(`the clip has the tones of all four Tracks: ${JSON.stringify(levels)}`, Object.values(levels).every((db) => db > -30));
  await page.screenshot("exported");

  // The longest length that fits 10 MB is the open Recording's: its Tracks take 640 kbit/s, one sound 160.
  await choosePreset(page, "Discord (10 MB)");
  const open = async (which: string) => {
    await page.click(recording(which));
    await until("the other recording", async () => (await shows(page, recordingIsOpen(which))) && recordingIsReady(page), 30_000);
  };
  /** Selects from `from` to about `to` s of a recording that is `lengthS` long; not from where a selection starts or ends, as a click there takes hold of it. */
  const select = async (from: number, to: number, lengthS: number) => {
    for (const [t, key] of [[from, "i"], [to, "o"]] as const) {
      await clickTimeline(page, t, lengthS);
      await until(`the video paused at ${t} s`, async () => (await videoStandsStill(page)) && close(await playheadSeconds(page), t, 1));
      await page.key(key);
    }
  };
  const atMost = (length: string) => exportNotice(`At most ${length} fits in 10 MB`);
  const says = async (length: string) => {
    await until(`the notice of ${length}`, () => shows(page, atMost(length)));
    console.log(`ok  too long a selection is told that at most ${length} fits`);
  };
  const fits = async (what: string) => {
    await until("the size in the selection's row", async () => (await exportCardText(page)).includes("≤ 10 MB"));
    check(`${what} fits 10 MB`, !(await shows(page, exportNotice("fits in"))));
  };
  const longId = `nightcap/bg/${basename(long.dir)}`;
  const longSteamId = `111111111/bg/${LONG_STEAM}`;
  await open(longId);
  await select(2, 80, LONG_S);
  await fits("78 s of Nightcap's");
  const before = readdirSync(exportsDir);
  await combo(page, CTRL, "e");
  await until("the second clip", async () => (await finishedJobTexts(page)).length === 2, 120_000);
  const clip = join(exportsDir, readdirSync(exportsDir).find((f) => f.endsWith(".mp4") && !before.includes(f))!);
  const [bytes, streams] = [statSync(clip).size, audioStreams(clip).join()];
  check(`and its clip is under 10 MB with all five streams: ${bytes} bytes, ${streams}`, bytes < 10_000_000 && streams === "Mix*,Game,Mic,Voice,Other");
  await select(5, 88, LONG_S);
  await says("1:20");
  await page.screenshot("too long, Nightcap");
  await open(longSteamId);
  await select(2, 86, LONG_STEAM_S);
  await fits("84 s of Steam's");
  await select(8, 178, LONG_STEAM_S);
  await says("2:45");
  await page.screenshot("too long, Steam");
  await open(longId);
  // The selection made here before is still there, and a click near one of its edges would take hold of it.
  const clearSelection = button("Clear the selection");
  if (await shows(page, clearSelection)) await page.click(clearSelection);
  await select(2, 86, LONG_S);
  await says("1:20");
  await page.click(button("Settings"));
  await page.click(settingsTab("About"));
  const about = await until("the folders", async () => {
    const text = await settingsText(page);
    return text.includes(nightcapRoot) && text;
  });
  check("About lists Nightcap's folder", /Nightcap\s+\S/.test(about));
  await page.screenshot("about");
  await page.click(settingsTab("Export"));
  await page.click(button("Use Steam's"));
  await page.key(ESC);
  await until("the video folder as the export folder", async () => (await exportFolder(page)) === join(home, "Videos"));
  console.log("ok  without an export folder in the settings, clips of Nightcap's go to the video folder");
  await page.screenshot("video folder");
}

await withApp(steps, { seed });
