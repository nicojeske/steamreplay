// The button that switches all four Track lanes off and on, and how the lanes share the timeline's height:
// which Recordings have the button, that no Track is read while the lanes are off, the eyes on switching
// on, the restart, a high and a low timeline, and the toolbar in the smallest window.
//
//   (cd src-tauri && cargo build --workspace) && node scripts/ui-check-lanes-room.ts [--visible]

import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { close } from "./ui-cutting.ts";
import { type Page, SHIFT, bin, check, ESC, profile, runDir, sleep, until, withApp } from "./ui-driver.ts";
import {
  button,
  buttonDown,
  buttonUp,
  cutOffControls,
  lanesButton,
  lanesPressed,
  mouser,
  moveTo,
  recording,
  rowsRoom,
  selectionTimes,
  settingsTab,
  shows,
  themeButton,
  toolbarSpare,
  trackPoint,
  tracks,
  waveHeight,
} from "./ui-finders.ts";
import { LANE, LANES, THIN, idOf, lane, lanes, lanesAreRead, lanesProfile, nightcapRoot, open, slowDecodes } from "./ui-lanes.ts";
import { type NightcapRecording, makeNightcap } from "./ui-nightcap.ts";

const STEAM = "bg_70_20261226_180000";
const steamRoot = join(runDir, "home/.local/share/Steam");
/** The least height of the Moments row. */
const MOMENTS = 62;
let talk: NightcapRecording;
let tones: NightcapRecording;
let later: NightcapRecording;
let unknown: NightcapRecording;

/** A loud tone from `from` to `to` s, else silence. */
const between = (from: number, to: number) => ({ lavfi: `aevalsrc='0.8*sin(2*PI*300*t)*between(t,${from},${to})':s=48000` });

function seed(): NodeJS.ProcessEnv {
  const make = (appid: number, game: string, hour: number, over = {}) =>
    makeNightcap(nightcapRoot, { appid, game, start: `2026-12-26T${hour}:00:00Z`, chunks: 20, ...over });
  talk = make(10, "Talk", 18, { sounds: { game: between(5, 10), mic: between(20, 25), voice: "silence", other: between(40, 45) } });
  tones = make(20, "Tones", 19);
  later = make(30, "Later", 20);
  unknown = make(40, "Unknown", 21, { format: 99 });
  // Steam's: the same footage; only the first of its sounds is used.
  mkdirSync(join(steamRoot, "steamapps"), { recursive: true });
  cpSync(tones.dir, join(steamRoot, "userdata/111111111/gamerecordings/video", STEAM), { recursive: true, filter: (f) => !f.endsWith("nightcap.json") });
  writeFileSync(join(steamRoot, "steamapps/appmanifest_70.acf"), `"AppState"\n{\n\t"appid"\t\t"70"\n\t"name"\t\t"Goblin Tunnels"\n}\n`);
  const env = lanesProfile();
  // Enough highlights for several rows of them.
  const suggestion = (i: number) => ({ startS: 2 + 8 * i, endS: 8 + 8 * i, kind: "funny", title: `Suggested moment number ${i + 1}`, reason: "Seeded", rank: 3 });
  execFileSync(bin("steamreplay-cli"), ["highlights", "suggest", "--recording", idOf(tones), "--model", "ui-check"], {
    input: JSON.stringify([0, 1, 2, 3, 4, 5].map(suggestion)),
    env: { ...process.env, ...profile, ...env },
  });
  return env;
}

const rows = async (page: Page) => (await tracks(page)).map((t) => t.name);
const height = async (page: Page, name: string) => (await tracks(page)).find((t) => t.name.endsWith(name))?.height ?? 0;
/** The heights of the Moments row and of the lanes, once they are those of a timeline that has settled. */
const heights = async (page: Page) => {
  const all = await tracks(page);
  return { moments: all.find((t) => t.name.endsWith("oments"))!.height, lanes: LANES.map((name) => all.find((t) => t.name === name)!.height) };
};
const inProportion = (moments: number, one: number) => close(moments, (one * MOMENTS) / LANE, 3);

/** As a restart of the app with a timeline `px` high; the window bounds it. */
async function restartWithTimeline(page: Page, px: number, id: string) {
  await page.js(`localStorage.setItem("ui.v2", JSON.stringify({ ...JSON.parse(localStorage.getItem("ui.v2")), timelineHeight: arguments[0] }))`, px);
  await page.reload();
  await until("the recordings", () => shows(page, recording(id)), 30_000);
  await open(page, id);
}

async function steps(page: Page) {
  const pointer = mouser(page);
  await until("the recordings", () => shows(page, recording(idOf(talk))), 30_000);

  await open(page, idOf(talk));
  await lanesAreRead(page);
  check("a Nightcap Recording has the button, pressed, and the lanes", (await lanesPressed(page)) === "true" && (await lanes(page)).length === 4);
  const atDefault = await heights(page);
  const [game, mic, voice, other] = atDefault.lanes;
  check(
    `the default height is shared by Moments and the lanes with sound: ${atDefault.moments}, ${atDefault.lanes.join(", ")}`,
    voice === THIN && game === mic && mic === other && mic > LANE && inProportion(atDefault.moments, mic),
  );
  check("and filled to the end", (await rowsRoom(page)).used === (await rowsRoom(page)).height && (await rowsRoom(page)).scrolls === 0);

  await restartWithTimeline(page, 640, idOf(talk));
  await lanesAreRead(page);
  const high = await heights(page);
  check(
    `a high timeline: ${high.moments}, ${high.lanes.join(", ")}`,
    high.lanes[2] === THIN && high.lanes[1] > mic + 10 && high.lanes[0] === high.lanes[1] && inProportion(high.moments, high.lanes[1]) && (await rowsRoom(page)).scrolls === 0,
  );
  const drawn = await until("the higher waveform", async () => {
    const px = await waveHeight(page, "Mic", 21, 24);
    // Loud: its reference level reaches the edge.
    return close(px, high.lanes[1] - 1, 2) && px;
  });
  console.log(`ok  the waveform of a higher lane is higher: ${Math.round(drawn)} px`);
  await page.screenshot("dark high");
  await page.click(button("Hide Mic"));
  await until("the hidden lane to be thin", async () => (await height(page, "Mic")) === THIN);
  const without = await heights(page);
  check(`a hidden lane gives its share to the others: ${without.moments}, ${without.lanes.join(", ")}`, without.lanes[0] > high.lanes[0] && inProportion(without.moments, without.lanes[0]));
  await page.click(button("Show Mic"));

  await page.click(lanesButton);
  await until("the lanes to go", async () => (await lanes(page)).length === 0);
  const off = await rowsRoom(page);
  check(`switched off, the lanes are gone: ${(await rows(page)).join(", ")}`, (await lanesPressed(page)) === "false" && (await rows(page)).length === 4 && off.used === off.height);
  await page.screenshot("dark high off");
  await page.reload();
  await until("the recordings", () => shows(page, recording(idOf(later))), 30_000);
  await open(page, idOf(later));
  check("and still off after a restart", (await lanesPressed(page)) === "false" && (await lanes(page)).length === 0);

  // A Track that was read while they were off would be in its cache and there at once.
  await sleep(3_000);
  slowDecodes(true);
  await page.click(lanesButton);
  await until("the lanes", async () => (await lanes(page)).length === 4);
  await sleep(1_000);
  check("no Track was read while they were off", (await lanes(page)).every((l) => l.note === "reading…"));

  await until("the first Track", async () => (await lane(page, "Mic"))!.height > THIN, 30_000);
  await page.click(lanesButton);
  await until("the lanes to go", async () => (await lanes(page)).length === 0);
  await sleep(7_000);
  await page.click(lanesButton);
  await until("the lanes", async () => (await lanes(page)).length === 4);
  await sleep(1_000);
  const resumed = await lanes(page);
  check(
    `switching off stopped the reading, and what was read stayed: ${resumed.map((l) => `${l.name} ${l.note || "read"}`).join(", ")}`,
    resumed.find((l) => l.name === "Mic")!.note === "" && ["Game", "Voice", "Other"].every((name) => resumed.find((l) => l.name === name)!.note === "reading…"),
  );
  slowDecodes(false);
  check("switched on, what is missing is read", (await lanesAreRead(page)).every((l) => l.height >= LANE));

  await page.click(button("Hide Mic"));
  await page.click(lanesButton);
  await page.click(lanesButton);
  await until("the lanes", async () => (await lanes(page)).length === 4);
  check("switched on, a hidden lane stays hidden", (await height(page, "Mic")) === THIN && (await height(page, "Game")) >= LANE);
  for (const name of ["Game", "Voice", "Other"]) await page.click(button(`Hide ${name}`));
  await until("four thin lines", async () => (await lanes(page)).every((l) => l.height === THIN));
  await page.click(lanesButton);
  await until("the lanes to go", async () => (await lanes(page)).length === 0);
  await page.click(lanesButton);
  await until("all four lanes", async () => (await lanes(page)).length === 4 && (await lanes(page)).every((l) => l.height >= LANE));
  check("switched on with all four hidden, all four show", true);

  // Tones has six highlights and sound on all four Tracks.
  await restartWithTimeline(page, 640, idOf(tones));
  await lanesAreRead(page);
  const many = { highlights: await height(page, "Highlights"), ...(await heights(page)) };
  check(
    `high, highlights have their rows and the rest is shared: ${many.highlights}, ${many.moments}, ${many.lanes.join(", ")}`,
    many.highlights > 50 && many.lanes.every((h) => h >= LANE && h === many.lanes[0]) && inProportion(many.moments, many.lanes[0]) && (await rowsRoom(page)).scrolls === 0,
  );
  await page.screenshot("dark high highlights");
  await restartWithTimeline(page, 315, idOf(tones));
  await lanesAreRead(page);
  const low = { highlights: await height(page, "Highlights"), ...(await heights(page)), scrolls: (await rowsRoom(page)).scrolls };
  check(
    `at the default height, highlights are one row before the timeline scrolls: ${low.highlights}, ${low.moments}, ${low.lanes.join(", ")}, scrolls ${low.scrolls}`,
    low.highlights === 28 && low.moments === MOMENTS && low.lanes.every((h) => h === LANE) && low.scrolls > 0,
  );

  await page.resize(960, 600);
  await pointer(moveTo(await trackPoint(page, "Loud moments", 12)));
  const shift = (type: "keyDown" | "keyUp") => page.perform({ type: "key", id: "keys", actions: [{ type, value: SHIFT }] });
  await shift("keyDown");
  await pointer(moveTo(await trackPoint(page, "Loud moments", 12)), buttonDown(), moveTo(await trackPoint(page, "Loud moments", 31)), buttonUp());
  await shift("keyUp");
  await until("a selection in the toolbar", () => selectionTimes(page));
  const spare = await toolbarSpare(page);
  const cut = await cutOffControls(page);
  // What times over an hour take more: two more digits and their colons.
  check(`at 960×600 the toolbar fits, with ${spare} px to spare: ${cut.join(", ") || "nothing cut off"}`, cut.length === 0 && spare >= 40);

  for (const theme of ["Dark", "Light"] as const) {
    await page.click(button("Settings"));
    await page.click(settingsTab("General"));
    await page.click(themeButton(theme));
    await page.key(ESC);
    await page.screenshot(`${theme} 960x600`);
    await page.click(lanesButton);
    await page.screenshot(`${theme} 960x600 off`);
    await page.click(lanesButton);
  }
  await page.resize(1440, 900);
  await restartWithTimeline(page, 640, idOf(talk));
  await lanesAreRead(page);
  await page.screenshot("light high");

  for (const [what, id] of [["an unknown format", idOf(unknown)], ["Steam's", `111111111/bg/${STEAM}`]]) {
    await open(page, id);
    await sleep(500);
    check(`a recording of ${what} has neither lanes nor button`, (await lanesPressed(page)) === null && (await lanes(page)).length === 0);
  }
}

await withApp(steps, { seed });
