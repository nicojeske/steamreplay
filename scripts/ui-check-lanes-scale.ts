// How high the Track lanes of a Nightcap Recording draw: each on its own scale, with the limit of the boost,
// lower with its volume slider, flat and pale at 0 %, with the percentage in the header, from the saved
// default volumes on, and also when the preview can't play the Tracks. Loud moments colour no lane.
//
//   (cd src-tauri && cargo build --workspace) && node scripts/ui-check-lanes-scale.ts [--visible]

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { close } from "./ui-cutting.ts";
import { type Page, check, ESC, KEYS, until, withApp } from "./ui-driver.ts";
import {
  button,
  focusTrackSlider,
  headersFit,
  lanePercentages,
  pinkColumns,
  recording,
  settingsTab,
  shows,
  themeButton,
  toast,
  trackSlider,
  trackVolumesButton,
  waveHeight,
  waveOpacity,
} from "./ui-finders.ts";
import { THIN, idOf, lane, lanes, lanesAreRead, lanesProfile, nightcapRoot, open } from "./ui-lanes.ts";
import { type NightcapRecording, makeNightcap } from "./ui-nightcap.ts";

let talk: NightcapRecording;
let next: NightcapRecording;
let broken: NightcapRecording;

const lavfi = (source: string) => ({ lavfi: `aevalsrc='${source}':s=48000` });

function seed(): NodeJS.ProcessEnv {
  const make = (appid: number, game: string, hour: number, over = {}) =>
    makeNightcap(nightcapRoot, { appid, game, start: `2026-12-26T${hour}:00:00Z`, chunks: 20, ...over });
  talk = make(10, "Talk", 18, {
    sounds: {
      // A quiet game with one half second that is far louder: a loud moment.
      game: lavfi("(0.1+0.7*between(t,40,40.5))*sin(2*PI*300*t)"),
      // Like speech at -30 dBFS: syllables, with silence between the sentences.
      mic: lavfi("0.0316*sin(2*PI*180*t)*sin(2*PI*3*t)*lt(mod(t,4),2.5)"),
      voice: "silence",
      // Steady noise at about -70 dBFS.
      other: { lavfi: "anoisesrc=r=48000:a=0.000316" },
    },
  });
  next = make(20, "Next", 19);
  broken = make(30, "Broken", 20);
  // Its Voice Track is no sound file.
  writeFileSync(join(broken.dir, "init-stream4.m4s"), "nothing to play");
  return lanesProfile({ settings: { trackVolumes: { game: 50, mic: 100, voice: 40, other: 100 } } });
}

/** A stretch of the first sentence, and all but the loud half second. */
const HEARD = [0, 9] as const;

/** The waveforms' heights, px, of the lanes that have one. */
async function heights(page: Page): Promise<Record<string, number>> {
  const all: Record<string, number> = {};
  for (const l of await lanes(page)) if (l.height > THIN) all[l.name] = await waveHeight(page, l.name, ...HEARD);
  return all;
}
const say = (h: Record<string, number>) => Object.entries(h).map(([name, px]) => `${name} ${Math.round(px * 10) / 10}`).join(", ");
/** How high a lane's waveform can be: the lane without its line. */
const full = async (page: Page, name: string) => ((await lane(page, name))?.height ?? 0) - 1;

/** Sets a Track's slider by its keys. */
async function slide(page: Page, name: string, ...keys: string[]) {
  if (!(await shows(page, trackSlider(name)))) await page.click(trackVolumesButton);
  await until("the sliders", () => shows(page, trackSlider(name)));
  await focusTrackSlider(page, name);
  for (const key of keys) await page.key(key);
}
const half = Array<string>(5).fill(KEYS.PageDown);

/** Waits until the lane is drawn about `px` high; how high it is. */
const drawnAt = (page: Page, name: string, px: number) =>
  until(`${name} drawn ${px} px high`, async () => {
    const h = await waveHeight(page, name, ...HEARD);
    return close(h, px, 1.6) && h;
  });

async function steps(page: Page) {
  await until("the recordings", () => shows(page, recording(idOf(talk))), 30_000);
  await open(page, idOf(talk));
  await lanesAreRead(page);
  const max = await full(page, "Game");

  const opened = await until("the waveforms", async () => {
    const all = await heights(page);
    return all.Game > 0 && all.Mic > 2 && all.Other > 0 && all;
  });
  check(`it opens with the saved default volumes: Game at 50 % is a quarter as high (${say(opened)} of ${max} px)`, close(opened.Game, max / 4, 1.6));
  check(`quiet speech is boosted by 24 dB, to half the lane: ${say(opened)}`, close(opened.Mic, max / 2, 1.6));
  check(`noise at -70 dBFS stays low: ${say(opened)}`, opened.Other <= 2);
  const said = await lanePercentages(page);
  check(`below 100 % the header says so, also for the silent Track: ${said.join(" | ")}`, said.join("|") === "50 %||40 %|");
  check("the silent one is thin and says so", (await lane(page, "Voice"))?.height === THIN && (await lane(page, "Voice"))?.note === "silent");
  await page.screenshot("opened");

  const pink = await until("a loud moment in the Moments row", async () => {
    const columns = await pinkColumns(page, "Loud moments");
    return columns.length > 0 && columns;
  });
  const inLanes = [await pinkColumns(page, "Game"), await pinkColumns(page, "Mic"), await pinkColumns(page, "Other")];
  check(`a loud moment (${pink.length} px of the Moments row) colours no lane`, inLanes.every((c) => c.length === 0));

  const mixBefore = await waveHeight(page, "Loud moments", ...HEARD);
  await slide(page, "Game", KEYS.End);
  await drawnAt(page, "Game", max);
  const raised = await heights(page);
  check(`the slider raises its own lane and no other: ${say(raised)}`, close(raised.Mic, opened.Mic, 0.1) && close(raised.Other, opened.Other, 0.1));
  check("at 100 % the header says nothing", (await lanePercentages(page))[0] === "");

  await slide(page, "Game", KEYS.Home);
  await drawnAt(page, "Game", 1);
  check("at 0 % the lane is a flat line and keeps its height", (await waveHeight(page, "Game", 0, 60)) <= 2 && (await lane(page, "Game"))?.height === max + 1);
  check("and pale, unlike the others", (await waveOpacity(page, "Game")) < 0.7 && (await waveOpacity(page, "Mic")) === 1);
  check("its header says 0 %", (await lanePercentages(page))[0] === "0 %");

  await slide(page, "Mic", ...half);
  await drawnAt(page, "Mic", max / 8);
  check("at 50 % speech is a quarter as high as at 100 %", true);
  check("the Moments row is as before", close(await waveHeight(page, "Loud moments", ...HEARD), mixBefore, 0.1));
  await slide(page, "Other", KEYS.PageDown);
  await slide(page, "Voice", KEYS.End, KEYS.Left);
  const all = await lanePercentages(page);
  check(`the percentage fits beside every name: ${all.join(" | ")}`, all.join("|") === "0 %|50 %|99 %|90 %" && (await headersFit(page)));
  await page.screenshot("turned down");
  await page.key(ESC);

  await page.click(button("Hide Mic"));
  await until("a hidden lane to be thin", async () => (await lane(page, "Mic"))?.height === THIN);
  check("a hidden lane's header has no percentage", (await lanePercentages(page))[1] === "");
  await page.click(button("Show Mic"));
  await until("the shown lane", async () => (await lanePercentages(page))[1] === "50 %");

  await page.click(trackVolumesButton);
  await page.click(button("Save as default"));
  await page.key(ESC);
  await open(page, idOf(next));
  await lanesAreRead(page);
  const saved = await lanePercentages(page);
  check(`the next Recording opens with what was saved as default: ${saved.join(" | ")}`, saved.join("|") === "0 %|50 %|99 %|90 %");
  await drawnAt(page, "Mic", (await full(page, "Mic")) / 4);
  check("and draws it: a tone at 50 % is a quarter as high", true);

  await open(page, idOf(broken));
  await until("the message", () => shows(page, toast("so you hear the Mix")), 30_000);
  await lanesAreRead(page);
  await slide(page, "Game", KEYS.End);
  await drawnAt(page, "Game", await full(page, "Game"));
  await slide(page, "Game", ...half);
  await drawnAt(page, "Game", (await full(page, "Game")) / 4);
  check("the lanes follow the sliders also while the Mix is heard", true);
  await page.key(ESC);

  await open(page, idOf(talk));
  await lanesAreRead(page);
  await slide(page, "Game", KEYS.End);
  await slide(page, "Mic", KEYS.End);
  await slide(page, "Voice", KEYS.End);
  await slide(page, "Other", KEYS.Home);
  await page.key(ESC);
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
}

await withApp(steps, { seed });
