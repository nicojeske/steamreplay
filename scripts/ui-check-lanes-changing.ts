// The Track lanes of a Recording that changes: it grows, also while its Tracks are being read, a silent Track
// gets sound, old footage is trimmed; and a Track that can't be read, with a retry.
//
//   (cd src-tauri && cargo build --workspace) && node scripts/ui-check-lanes-changing.ts [--visible]

import { copyFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { close, seek } from "./ui-cutting.ts";
import { type Page, check, ESC, KEYS, sleep, until, withApp } from "./ui-driver.ts";
import { analysisButton, button, focusTrackSlider, lanePercentages, laneText, lanesButton, lengthText, playheadSeconds, recording, retryOnTrack as retry, rowsRoom, settingsTab, shows, themeButton, trackSlider, trackVolumesButton, waveHeight } from "./ui-finders.ts";
import { LANE, LANES, THIN, cancelMix, idOf, lane, lanes, lanesAreRead, lanesProfile, nightcapRoot, open, slowDecodes } from "./ui-lanes.ts";
import { type NightcapRecording, makeNightcap } from "./ui-nightcap.ts";

let growing: NightcapRecording;
let broken: NightcapRecording;
let halted: NightcapRecording;

/** Quiet for its first sound, loud for the one that comes when it grows. */
const LOUDER = { lavfi: "aevalsrc='sin(2*PI*300*t)*(0.1*between(t,40,45)+0.8*between(t,80,83))':s=48000" };

/** A loud tone during `spans` (s), else silence. */
const during = (...spans: [number, number][]) => ({
  lavfi: `aevalsrc='0.8*sin(2*PI*300*t)*(${spans.map(([from, to]) => `between(t,${from},${to})`).join("+")})':s=48000`,
});

const voiceInit = (of = broken) => join(of.dir, "init-stream4.m4s");

function seed(): NodeJS.ProcessEnv {
  growing = makeNightcap(nightcapRoot, {
    appid: 10,
    game: "Growing",
    start: "2026-12-26T18:00:00Z",
    chunks: 20,
    // Voice is silent for the first minute.
    sounds: { game: during([5, 10], [80, 83]), mic: during([20, 25], [80, 83]), voice: during([62, 70], [80, 83]), other: LOUDER },
  });
  broken = makeNightcap(nightcapRoot, { appid: 20, game: "Broken", start: "2026-12-26T19:00:00Z", chunks: 20 });
  halted = makeNightcap(nightcapRoot, { appid: 30, game: "Halted", start: "2026-12-26T20:00:00Z", chunks: 20 });
  for (const recording of [broken, halted]) {
    copyFileSync(voiceInit(recording), `${voiceInit(recording)}.whole`);
    writeFileSync(voiceInit(recording), "nothing to play");
  }
  return lanesProfile();
}

async function steps(page: Page) {
  await until("the recordings", () => shows(page, recording(idOf(growing))), 30_000);
  /** Seconds of the open recording. */
  let length = 60;
  const refresh = async (newLength: number) => {
    length = newLength;
    const text = `${Math.floor(length / 60)}:${`${length % 60}`.padStart(2, "0")}`;
    await page.click(button("Refresh the recordings"));
    await until(`the length ${text}`, async () => (await lengthText(page)).includes(text), 30_000);
  };
  /** Whether a lane has its sound from `from` to `to` s and none in the 3 s before and after. */
  const soundsAt = async (name: string, from: number, to: number) => {
    const high = (a: number, b: number) => waveHeight(page, name, a, b, length);
    return (await high(from + 1, to - 1)) > 10 && (await high(from - 4, from - 1)) <= 2 && (await high(to + 1, to + 4)) <= 2;
  };
  /** Waits until `done`; what the lanes said that they mustn't meanwhile. */
  const watch = async (what: string, done: () => Promise<boolean>) => {
    const wrong = new Set<string>();
    await until(what, async () => {
      for (const l of await lanes(page)) if (l.note === "reading…" || (l.height === THIN && l.name !== "Voice")) wrong.add(`${l.name} ${l.note}`);
      return done();
    }, 40_000);
    return [...wrong];
  };

  await open(page, idOf(growing));
  const before = await lanesAreRead(page);
  check("Voice is silent at first", before.every((l) => (l.name === "Voice" ? l.note === "silent" : l.height >= LANE)));

  slowDecodes(true);
  growing.append(4);
  await refresh(72);
  check("grown, the lanes show what they had, at its place", (await soundsAt("Mic", 20, 25)) && (await soundsAt("Game", 5, 10)));
  await page.screenshot("grown, being read");
  let wrong = await watch("Voice to get its sound", async () => ((await lane(page, "Voice"))?.height ?? 0) >= LANE && soundsAt("Voice", 62, 70));
  check(`no lane went back to “reading…” or to a thin line: ${wrong.join(", ")}`, wrong.length === 0);
  await page.screenshot("Voice has sound");

  // Grown twice, the second time while Mic or Voice is read after the first.
  growing.append(2);
  await refresh(78);
  await sleep(3_000);
  growing.append(3);
  await refresh(87);
  const lone = await waveHeight(page, "Other", 41, 44, length);
  const mixed: number[] = [];
  const complete = async () => {
    // Its loud end is there only with the scale that belongs to it, on which its quiet part is low.
    if ((await waveHeight(page, "Other", 81, 82, length)) > 10) mixed.push(await waveHeight(page, "Other", 41, 44, length));
    for (const name of LANES) if (!(await soundsAt(name, 80, 83))) return false;
    return true;
  };
  wrong = await watch("all lanes to be complete", complete);
  check("grown again while being read, each lane is complete and none was gone meanwhile", wrong.length === 0);
  await sleep(5_000);
  check("and stays so", await complete());
  check(`a Track that got louder has its new scale together with its new waveform: ${lone} px, then ${mixed.join(", ")}`, lone > 20 && mixed.length > 0 && mixed.every((h) => h < lone / 4));

  growing.trim(4);
  growing.append(1);
  await refresh(78);
  check("trimmed, the lanes are at their new place before they are read again", (await soundsAt("Mic", 8, 13)) && (await soundsAt("Voice", 50, 58)));
  await page.screenshot("trimmed, being read");
  // Gone before its turn, and not known to the open recording.
  growing.trim(2);
  await sleep(12_000);
  const cut = await lanesAreRead(page);
  check(`footage that went while they were read is no error: ${cut.map((l) => `${l.name} ${l.height}`).join(", ")}`, cut.every((l) => l.height >= LANE));
  const inLine = async () => (await soundsAt("Mic", 20 - (87 + 3 - length), 25 - (87 + 3 - length))) && (await soundsAt("Voice", 62 - (90 - length), 70 - (90 - length)));
  check("and they are in line with the picture", await inLine());
  slowDecodes(false);
  await refresh(72);
  await until("the lanes at their place after another Refresh", inLine);
  await until("the Mix in line with them", async () => (await waveHeight(page, "Loud moments", 3, 6, length)) > 10 && (await waveHeight(page, "Loud moments", 9, 12, length)) <= 2);
  await page.screenshot("trimmed");

  // Switched off, no Track is read, so what is kept is of before the trim.
  await page.click(lanesButton);
  await until("the lanes to go", async () => (await lanes(page)).length === 0);
  growing.trim(1);
  growing.append(1);
  slowDecodes(true);
  await refresh(72);
  await until("the new Mix", async () => (await waveHeight(page, "Loud moments", 0.5, 3, length)) > 10 && (await waveHeight(page, "Loud moments", 6, 9, length)) <= 2, 20_000);
  await page.click(lanesButton);
  await until("the lanes again", async () => (await lanes(page)).length === 4);
  await sleep(300);
  check("trimmed while they were off, the lanes are at their place at once", (await soundsAt("Voice", 41, 49)) && (await lane(page, "Voice"))?.note === "");
  slowDecodes(false);

  await open(page, idOf(broken));
  const all = await lanesAreRead(page);
  const says = await laneText(page, "Voice");
  check(`Voice can't be read and says why, as high as a lane: ${says}`, all.every((l) => l.height >= LANE) && says.includes("Voice could not be read: "));
  const [error, room] = [all.find((l) => l.name === "Voice")?.height, await rowsRoom(page)];
  check(`the error is no higher than it must be, and all rows fit: ${error} px, ${room.used} of ${room.height}`, error === LANE && room.scrolls === 0 && room.used === room.height);
  for (const name of ["Game", "Mic", "Other"]) await until(`the waveform of ${name}`, async () => (await waveHeight(page, name, 20, 40)) > 2);
  check("the Mix and the moments' track are there", (await waveHeight(page, "Loud moments", 20, 40)) > 2);
  await seek(page, 5);
  await page.key(" ");
  await until("it to play", async () => (await playheadSeconds(page)) >= 7);
  await page.key("k");
  await seek(page, 5);
  await page.click(trackVolumesButton);
  await until("the sliders", () => shows(page, trackSlider("Voice")));
  for (const [key, percent] of [[KEYS.PageDown, "90 %"], [KEYS.Home, "0 %"]]) {
    await focusTrackSlider(page, "Voice");
    await page.key(key);
    await until(`${percent} beside the error`, async () => (await lanePercentages(page))[2] === percent);
    check(`at ${percent} the error stays as it is`, (await lane(page, "Voice"))?.height === LANE && (await laneText(page, "Voice")) === says);
  }
  await page.screenshot("broken at 0 %");
  await page.key(KEYS.End);
  await until("100 % again", async () => (await lanePercentages(page))[2] === "");
  await page.key(ESC);
  slowDecodes(true);
  // Which Track each request to analyse from now on is for.
  await page.js(`window.asked = [];
    const send = window.fetch;
    window.fetch = (url, options) => {
      if (String(url).split("/").pop() === "analyze_audio") {
        const body = typeof options.body === "string" ? options.body : new TextDecoder().decode(options.body);
        window.asked.push(JSON.parse(body).track);
      }
      return send(url, options);
    };`);
  await page.click(retry("Voice"));
  await until("Voice to be read again", async () => (await lane(page, "Voice"))?.note === "reading…");
  check("a retry leaves the other lanes", (await lanes(page)).filter((l) => l.height >= LANE).length === 3);
  await until("the error again", () => shows(page, retry("Voice")), 20_000);
  check("and doesn't seek", close(await playheadSeconds(page), 5, 0.2));
  const asked = await page.js<string[]>("return window.asked");
  check(`a retry reads only that Track: ${asked.join(", ")}`, asked.join() === "voice");

  // A retry while the Mix's analysis is cancelled: no other Track is read, this one is.
  broken.append(1);
  await page.click(button("Refresh the recordings"));
  await cancelMix(page);
  await page.click(retry("Voice"));
  await until("a note on Voice", async () => (await lane(page, "Voice"))?.note);
  const note = (await lane(page, "Voice"))?.note;
  check(`a retry while the Mix is not analysed says that it reads: ${note}`, note === "reading…");
  await until("the error again", () => shows(page, retry("Voice")), 20_000);
  await page.click(analysisButton("Analyse again"));
  await until("the Mix again", async () => !(await shows(page, analysisButton("Analyse again"))) && (await waveHeight(page, "Loud moments", 20, 40, 63)) > 2, 20_000);

  for (const theme of ["Dark", "Light"] as const) {
    await page.click(button("Settings"));
    await page.click(settingsTab("General"));
    await page.click(themeButton(theme));
    await page.key(ESC);
    for (const [width, height] of [[1440, 900], [960, 600]]) {
      await page.resize(width, height);
      await sleep(300);
      await page.screenshot(`broken ${theme} ${width}x${height}`);
    }
    await page.resize(1440, 900);
  }

  renameSync(`${voiceInit()}.whole`, voiceInit());
  await page.click(retry("Voice"));
  await until("the lane of Voice", async () => ((await lane(page, "Voice"))?.height ?? 0) >= LANE && (await waveHeight(page, "Voice", 20, 40)) > 2, 20_000);
  check("readable again, its lane shows after a retry", !(await shows(page, retry("Voice"))) && close(await playheadSeconds(page), 5, 0.2));
  await page.screenshot("retried");

  // Switched off while a retry reads: it stops, so switched on again the Track still has to be read.
  await open(page, idOf(halted));
  await lanesAreRead(page);
  renameSync(`${voiceInit(halted)}.whole`, voiceInit(halted));
  await page.click(retry("Voice"));
  await until("Voice to be read again", async () => (await lane(page, "Voice"))?.note === "reading…");
  await page.click(lanesButton);
  await until("the lanes to go", async () => (await lanes(page)).length === 0);
  await sleep(5_000);
  await page.click(lanesButton);
  await until("the lanes again", async () => (await lanes(page)).length === 4);
  await sleep(500);
  const after = (await lane(page, "Voice"))?.note;
  check(`switched off during a retry, it was stopped: ${after}`, after === "reading…");
  slowDecodes(false);
}

await withApp(steps, { seed });
