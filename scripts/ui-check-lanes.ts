// The Tracks of a Nightcap Recording as lanes on the timeline: which there are, that each shows its own sound
// or says "silent", that they are read after the Mix and one after the other, their eyes, and the mouse on them.
//
//   (cd src-tauri && cargo build --workspace) && node scripts/ui-check-lanes.ts [--visible]

import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { close } from "./ui-cutting.ts";
import { type Page, SHIFT, check, ESC, runDir, sleep, until, withApp } from "./ui-driver.ts";
import {
  button,
  buttonDown,
  buttonUp,
  mouser,
  moveTo,
  playheadSeconds,
  press,
  recording,
  rulerTimes,
  seconds,
  selectionTimes,
  settingsTab,
  shows,
  themeButton,
  trackPoint,
  tracks,
  waveHeight,
} from "./ui-finders.ts";
import { LANE, LANES, THIN, idOf, lane, lanes, lanesAreRead, lanesProfile, nightcapRoot, open, slowDecodes } from "./ui-lanes.ts";
import { type NightcapRecording, makeNightcap } from "./ui-nightcap.ts";

const STEAM = "bg_70_20261226_180000";
const steamRoot = join(runDir, "home/.local/share/Steam");
let talk: NightcapRecording;
let tones: NightcapRecording;
let left: NightcapRecording;
let unknown: NightcapRecording;

/** A loud tone from `from` to `to` s, else silence. */
const between = (from: number, to: number) => ({ lavfi: `aevalsrc='0.8*sin(2*PI*300*t)*between(t,${from},${to})':s=48000` });

function seed(): NodeJS.ProcessEnv {
  const make = (appid: number, game: string, hour: number, over = {}) =>
    makeNightcap(nightcapRoot, { appid, game, start: `2026-12-26T${hour}:00:00Z`, chunks: 20, ...over });
  talk = make(10, "Talk", 18, { sounds: { game: between(5, 10), mic: between(20, 25), voice: "silence", other: between(40, 45) } });
  tones = make(20, "Tones", 19);
  left = make(30, "Left", 20);
  unknown = make(40, "Unknown", 21, { format: 99 });
  // Steam's: the same footage; only the first of its sounds is used.
  mkdirSync(join(steamRoot, "steamapps"), { recursive: true });
  cpSync(tones.dir, join(steamRoot, "userdata/111111111/gamerecordings/video", STEAM), { recursive: true, filter: (f) => !f.endsWith("nightcap.json") });
  writeFileSync(join(steamRoot, "steamapps/appmanifest_70.acf"), `"AppState"\n{\n\t"appid"\t\t"70"\n\t"name"\t\t"Goblin Tunnels"\n}\n`);
  return lanesProfile();
}

async function steps(page: Page) {
  const pointer = mouser(page);
  const shift = (type: "keyDown" | "keyUp") => page.perform({ type: "key", id: "keys", actions: [{ type, value: SHIFT }] });
  await until("the recordings", () => shows(page, recording(idOf(talk))), 30_000);

  slowDecodes(true);
  await open(page, idOf(talk));
  const waiting = await lanes(page);
  check(`once the Mix is there, the Tracks are still being read: ${waiting.map((l) => `${l.name} ${l.note}`).join(", ")}`, waiting.length === 4 && waiting.every((l) => l.note === "reading…" && l.height === THIN));
  await page.screenshot("reading");
  const order: string[] = [];
  await until("all Tracks", async () => {
    for (const l of await lanes(page)) if (l.note !== "reading…" && !order.includes(l.name)) order.push(l.name);
    return order.length === 4;
  }, 30_000);
  check(`they are read one after the other: ${order.join(", ")}`, order.join() === "Mic,Voice,Game,Other");

  const rows = (await tracks(page)).map((t) => t.name);
  check(`the lanes are between Moments and Exports: ${rows.join(", ")}`, /oments,Game,Mic,Voice,Other,Exports,Markers$/.test(rows.join()));
  const found = await lanes(page);
  check(`the one without sound is thin and says so: ${found.map((l) => `${l.name} ${l.height} ${l.note}`).join(", ")}`, found.every((l) => (l.name === "Voice" ? l.height === THIN && l.note === "silent" : l.height >= LANE && l.note === "")));
  const TALKS: [string, number][] = [["Game", 5], ["Mic", 20], ["Other", 40]];
  // The three lanes with sound are equally high, at least `LANE`.
  const high = (await lane(page, "Mic"))!.height;
  for (const [name] of TALKS) {
    const heights = await until(`the waveform of ${name}`, async () => {
      const all: number[] = [];
      for (const [, from] of TALKS) all.push(Math.round(await waveHeight(page, name, from + 1, from + 4)));
      return Math.max(...all) > 2 && all;
    });
    // Loud: its reference level reaches the edge.
    check(`${name} shows its own sound and no other's: ${heights.join(", ")} px`, heights.every((h, i) => (TALKS[i][0] === name ? close(h, high - 1, 2) : h <= 2)));
  }
  await page.screenshot("dark");

  // The Tracks' caches are there now; one that is decoded again would take 2 s.
  await open(page, idOf(tones));
  await open(page, idOf(talk));
  const start = Date.now();
  await lanesAreRead(page);
  check(`opened again, they are there at once (${Date.now() - start} ms after the video)`, Date.now() - start < 1_000);

  await open(page, idOf(left));
  await until("the first Track", async () => ((await lane(page, "Mic"))?.height ?? 0) >= LANE, 30_000);
  await open(page, idOf(talk));
  await sleep(5_000);
  await open(page, idOf(left));
  await until("the Track that was read", async () => ((await lane(page, "Mic"))?.height ?? 0) >= LANE);
  check("a Recording that was left wasn't read on", (await lane(page, "Voice"))?.note === "reading…");
  slowDecodes(false);
  check("and is now", (await lanesAreRead(page)).every((l) => l.height >= LANE));

  await open(page, idOf(talk));
  await lanesAreRead(page);
  await page.click(button("Hide Mic"));
  await until("a hidden lane to be thin", async () => (await lane(page, "Mic"))?.height === THIN);
  await page.click(button("Hide Voice"));
  await until("the hidden silent one to say nothing", async () => (await lane(page, "Voice"))?.note === "");
  check("the others stay", (await lanes(page)).filter((l) => l.height >= LANE).map((l) => l.name).join() === "Game,Other");
  await page.reload();
  await until("the recordings", () => shows(page, recording(idOf(talk))), 30_000);
  await open(page, idOf(talk));
  const reloaded = await until("the lanes after a restart", async () => {
    const all = await lanes(page);
    return (all.find((l) => l.name === "Game")?.height ?? 0) >= LANE && all;
  });
  check("both are still hidden after a restart", ["Mic", "Voice"].every((name) => reloaded.some((l) => l.name === name && l.height === THIN && l.note === "")));
  await page.click(button("Show Mic"));
  await page.click(button("Show Voice"));
  await until("the shown lane", async () => ((await lane(page, "Mic"))?.height ?? 0) >= LANE);
  check("shown again, the silent one says so", (await lane(page, "Voice"))?.note === "silent");

  await page.key("k");
  for (const [name, t] of [["Mic", 22], ["Voice", 33]] as const) {
    await pointer(moveTo(await trackPoint(page, name, t)), ...press());
    await until(`the playhead at the click on ${name}`, async () => close(await playheadSeconds(page), t, 0.2));
  }
  console.log("ok  a click on a lane seeks, also on a thin one");
  await shift("keyDown");
  await pointer(moveTo(await trackPoint(page, "Game", 12)), buttonDown(), moveTo(await trackPoint(page, "Other", 31)), buttonUp());
  await shift("keyUp");
  const [from, to] = (await selectionTimes(page)).map(seconds);
  check(`Shift+drag from lane to lane selects ${from}–${to}`, close(from, 12, 0.2) && close(to, 31, 0.2));
  await page.screenshot("selected");

  const over = await trackPoint(page, "Mic", 30);
  await page.perform({ type: "wheel", id: "wheel", actions: [{ type: "scroll", x: over.x, y: over.y, deltaX: 0, deltaY: -400 }] });
  const zoomed = await until("the wheel to zoom", async () => {
    const times = await rulerTimes(page);
    return times[0] > 0 && times;
  });
  await pointer(moveTo(over), buttonDown(), moveTo({ x: over.x + 200, y: over.y }), buttonUp());
  await until("a drag to pan", async () => (await rulerTimes(page))[0] < zoomed[0]);
  console.log("ok  on a lane, the wheel zooms and a drag pans");
  await page.key("0");
  await until("all of the recording", async () => (await rulerTimes(page))[0] === 0);

  for (const theme of ["Dark", "Light"] as const) {
    await page.click(button("Settings"));
    await page.click(settingsTab("General"));
    await page.click(themeButton(theme));
    await page.key(ESC);
    for (const [width, height] of [[1440, 900], [960, 600]]) {
      await page.resize(width, height);
      await page.screenshot(`${theme} ${width}x${height}`);
    }
    await page.resize(1440, 900);
  }

  for (const [what, id] of [["an unknown format", idOf(unknown)], ["Steam's", `111111111/bg/${STEAM}`]]) {
    await open(page, id);
    await sleep(500);
    const rows = (await tracks(page)).map((t) => t.name);
    check(`a recording of ${what} has no lanes: ${rows.join(", ")}`, rows.length === 4 && !rows.some((name) => LANES.includes(name)));
  }
}

await withApp(steps, { seed });
