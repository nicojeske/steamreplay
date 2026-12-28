// Nightcap's recordings beside Steam's, found through its pointer file: name, markers, playing, the
// export folder, and all four Tracks in the sound of the clip.
//
//   (cd src-tauri && cargo build --workspace) && node scripts/ui-check-nightcap.ts [--visible]

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { close, seek } from "./ui-cutting.ts";
import { type Page, check, combo, CTRL, dataDir, ESC, finished, runDir, until, withApp, withFakeOpeners } from "./ui-driver.ts";
import {
  button,
  exportCardText,
  exportFolder,
  finishedJobTexts,
  libraryText,
  markerLabels,
  pageText,
  playheadSeconds,
  recording,
  recordingIsReady,
  selectionTimes,
  settingsTab,
  settingsText,
  shows,
  tab,
  videoStandsStill,
} from "./ui-finders.ts";
import { type NightcapRecording, makeNightcap, pointAt, trackLevels } from "./ui-nightcap.ts";

const home = join(runDir, "home");
const nightcapRoot = join(runDir, "night cap");
const exportsDir = join(runDir, "exports");
const STEAM = "bg_70_20261226_180000";
let shortcut: NightcapRecording;

/** One recording of Steam's in a fake Steam folder and one of Nightcap's, without the folder override. */
function seed(): NodeJS.ProcessEnv {
  const steam = join(home, ".local/share/Steam");
  const dir = join(steam, "userdata/111111111/gamerecordings/video", STEAM);
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(steam, "steamapps"));
  writeFileSync(join(steam, "steamapps/appmanifest_70.acf"), `"AppState"\n{\n\t"appid"\t\t"70"\n\t"name"\t\t"Goblin Tunnels"\n}\n`);
  execFileSync("ffmpeg", [
    ..."-hide_banner -nostdin -v error -f lavfi -i testsrc2=size=640x360:rate=30:duration=60".split(" "),
    ..."-f lavfi -i sine=frequency=440:sample_rate=48000:duration=60".split(" "),
    ..."-c:v libx264 -preset ultrafast -g 90 -keyint_min 90 -sc_threshold 0 -pix_fmt yuv420p -c:a aac -ac 2".split(" "),
    ..."-f dash -seg_duration 3 -use_template 1 -use_timeline 0 -init_seg_name init-stream$RepresentationID$.m4s".split(" "),
    ...["-media_seg_name", "chunk-stream$RepresentationID$-$Number%05d$.m4s", join(dir, "session.mpd")],
  ]);
  finished(dir);
  const markers = [{ timeMs: 6_000 }, { timeMs: 33_000 }, { timeMs: 45_000, achievement: "First Win" }];
  // Trimmed already, so its video starts 30 s into the Recording and the first marker is gone.
  shortcut = makeNightcap(nightcapRoot, { appid: 3_111_222_333, game: "My Shortcut", firstChunk: 11, chunks: 20, markers: markers.slice(1) });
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
