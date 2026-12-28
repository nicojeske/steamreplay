// Recordings of Nightcap's whose Tracks SteamReplay can't use: another format version, or an unreadable
// `nightcap.json`. They play, analyse and export with the Mix, and a note under the player says why.
//
//   (cd src-tauri && cargo build --workspace) && node scripts/ui-check-nightcap-format.ts [--visible]

import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { seek } from "./ui-cutting.ts";
import { type Page, check, combo, CTRL, dataDir, ESC, runDir, until, withApp, withFakeOpeners } from "./ui-driver.ts";
import {
  button,
  finishedJobTexts,
  libraryText,
  playheadSeconds,
  recording,
  recordingIsReady,
  settingsTab,
  shows,
  themeButton,
  videoStandsStill,
} from "./ui-finders.ts";
import { type NightcapRecording, makeNightcap, pointAt, trackLevels } from "./ui-nightcap.ts";

const home = join(runDir, "home");
const nightcapRoot = join(runDir, "nightcap");
const exportsDir = join(runDir, "exports");
let newer: NightcapRecording;
let broken: NightcapRecording;
let known: NightcapRecording;

function seed(): NodeJS.ProcessEnv {
  const steam = join(home, ".local/share/Steam");
  mkdirSync(join(steam, "steamapps"), { recursive: true });
  writeFileSync(join(steam, "steamapps/appmanifest_70.acf"), `"AppState"\n{\n\t"appid"\t\t"70"\n\t"name"\t\t"Goblin Tunnels"\n}\n`);
  // A future version: other types, and of the streams only video and the Mix.
  newer = makeNightcap(nightcapRoot, { appid: 70, start: "2026-12-27T21:00:00Z", chunks: 20 });
  writeFileSync(join(newer.dir, "nightcap.json"), JSON.stringify({ format: "2", game: { name: "Newer" }, streams: [] }));
  for (const file of readdirSync(newer.dir)) if (/stream[2-5]/.test(file)) rmSync(join(newer.dir, file));
  broken = makeNightcap(nightcapRoot, { appid: 4_000_002, start: "2026-12-27T20:00:00Z", chunks: 20 });
  writeFileSync(join(broken.dir, "nightcap.json"), "");
  known = makeNightcap(nightcapRoot, { appid: 4_000_003, game: "Known Format", start: "2026-12-27T19:00:00Z", chunks: 20 });
  pointAt(nightcapRoot);
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ exportDirOverride: exportsDir }));
  return { HOME: home, PATH: withFakeOpeners() };
}

const note = (page: Page) =>
  page.js<string | null>(`return document.querySelector('[aria-label="Player"] .tracks-note')?.innerText ?? null`);

/** The note's box and the video's, to see that it is in the player's panel and the video keeps its room. */
const room = (page: Page) =>
  page.js<{ inside: boolean; video: number }>(`const p = document.querySelector('[aria-label="Player"]').getBoundingClientRect();
    const n = document.querySelector('.tracks-note').getBoundingClientRect();
    return { inside: n.bottom <= p.bottom && n.left >= p.left && n.right <= p.right, video: document.querySelector('.video-frame').getBoundingClientRect().height }`);

async function open(page: Page, r: NightcapRecording) {
  const id = `nightcap/bg/${basename(r.dir)}`;
  await page.click(recording(id));
  await until("the recording", () => recordingIsReady(page), 30_000);
}

async function theme(page: Page, name: "Dark" | "Light") {
  await page.click(button("Settings"));
  await page.click(settingsTab("General"));
  await page.click(themeButton(name));
  await page.key(ESC);
}

async function steps(page: Page) {
  await until("the recordings", () => shows(page, recording(basename(newer.dir))), 30_000);
  const library = await libraryText(page);
  check("a newer format whose game is no text has Steam's name", library.includes("Goblin Tunnels") && !library.includes("Newer"));
  check("an unreadable nightcap.json leaves no name", library.includes("App 4000002"));

  await open(page, newer);
  const said = await note(page);
  check(`a newer format has its note: ${said}`, said?.includes("update SteamReplay for its Tracks") === true);
  await seek(page, 5);
  const from = await playheadSeconds(page);
  await page.key(" ");
  await until("the video to play", async () => (await playheadSeconds(page)) > from + 1.5);
  await page.key("k");
  await until("the video to stop", () => videoStandsStill(page));
  console.log("ok  without streams 2 to 5 it is analysed and plays");
  await seek(page, 10);
  await page.key("i");
  await seek(page, 16);
  await page.key("o");
  await combo(page, CTRL, "e");
  await until("the clip", async () => (await finishedJobTexts(page)).length === 1, 60_000);
  const levels = trackLevels(join(exportsDir, readdirSync(exportsDir).find((f) => f.endsWith(".mp4"))!));
  check(`its clip has the Mix: ${JSON.stringify(levels)}`, Object.values(levels).every((db) => db > -30));

  for (const name of ["Dark", "Light"] as const) {
    await theme(page, name);
    for (const [width, height] of [[1440, 900], [960, 600]]) {
      await page.resize(width, height);
      const { inside, video } = await room(page);
      check(`${name} ${width}×${height}: the note is inside the player, the video ${Math.round(video)} high`, inside && video > 100);
      await page.screenshot(`newer ${name} ${width}x${height}`);
    }
    await page.resize(1440, 900);
  }

  await open(page, broken);
  const saidBroken = await note(page);
  check(`an unreadable nightcap.json has its own note: ${saidBroken}`, saidBroken?.includes("missing or unreadable") === true);
  await page.resize(960, 600);
  await page.screenshot("unreadable 960x600");
  await page.resize(1440, 900);

  await open(page, known);
  check("a known format has no note", (await note(page)) === null);
  await page.screenshot("known");
}

await withApp(steps, { seed });
