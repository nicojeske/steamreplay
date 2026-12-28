// The volumes of a Nightcap Recording's Tracks: heard in the preview at once and in time with the picture,
// kept for that Recording only unless saved as default, and none of it for other recordings. Clips take no
// notice of them: exports, joined ones too, and approved highlights have the full Mix and all four Tracks.
//
//   (cd src-tauri && cargo build --workspace) && node scripts/ui-check-tracks.ts [--visible]

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { clickTimeline, seek } from "./ui-cutting.ts";
import { type Page, bin, check, combo, CTRL, dataDir, ENTER, ESC, KEYS, profile, runDir, sleep, storedRecords, until, withApp, withFakeOpeners } from "./ui-driver.ts";
import {
  button,
  catchTracks,
  focusedTitle,
  focusTrackSlider,
  highlightRow,
  highlightRowByTitle,
  leaveFocus,
  lengthText,
  playheadSeconds,
  recording,
  recordingIsReady,
  shows,
  tab,
  toast,
  trackOffsets,
  trackSlider,
  trackSliderValues,
  dropTrackVolumes,
  recordingIsOpen,
  trackStates,
  trackVolumesButton,
  trackVolumesNote,
  videoStandsStill,
} from "./ui-finders.ts";
import { type NightcapRecording, audioStreams, makeNightcap, pointAt, trackLevels } from "./ui-nightcap.ts";
import { canListen, heardLevels, startSound } from "./ui-sound.ts";

const nightcapRoot = join(runDir, "nightcap");
const exportsDir = join(runDir, "exports");
const steamRoot = join(runDir, "home/.local/share/Steam");
const STEAM = "bg_70_20261226_180000";
const SUGGESTION = "A moment on the Mix";
const NOTE = "For the preview only. Clips keep every Track as it was recorded.";
const NO_TRACKS = "The Tracks can't be played here, so you hear the Mix.";
let first: NightcapRecording;
let second: NightcapRecording;
let broken: NightcapRecording;
let unknown: NightcapRecording;
let growing: NightcapRecording;
const YOU = { personId: 1, name: "Seer", server: "http://127.0.0.1" };
const idOf = (r: NightcapRecording) => `nightcap/bg/${basename(r.dir)}`;

const sound = canListen ? await startSound() : {};

function seed(): NodeJS.ProcessEnv {
  const make = (appid: number, game: string, hour: number, over = {}) =>
    makeNightcap(nightcapRoot, { appid, game, start: `2026-12-26T${hour}:00:00Z`, chunks: 20, ...over });
  first = make(10, "First", 18);
  second = make(20, "Second", 19);
  broken = make(30, "Broken", 20);
  // Its Voice Track is no sound file.
  writeFileSync(join(broken.dir, "init-stream4.m4s"), "nothing to play");
  unknown = make(40, "Unknown", 21, { format: 99 });
  growing = make(50, "Growing", 22, { chunks: 24 });
  // Steam's: the same footage, which has one sound more than Steam's would; only the first is used.
  const steam = join(steamRoot, "userdata/111111111/gamerecordings/video", STEAM);
  mkdirSync(join(steamRoot, "steamapps"), { recursive: true });
  cpSync(first.dir, steam, { recursive: true, filter: (f) => !f.endsWith("nightcap.json") });
  writeFileSync(join(steamRoot, "steamapps/appmanifest_70.acf"), `"AppState"\n{\n\t"appid"\t\t"70"\n\t"name"\t\t"Goblin Tunnels"\n}\n`);
  pointAt(nightcapRoot);
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ exportDirOverride: exportsDir, youAre: YOU }));
  const env = { HOME: join(runDir, "home"), PATH: withFakeOpeners(), ...sound };
  execFileSync(bin("steamreplay-cli"), ["highlights", "suggest", "--recording", idOf(first), "--model", "ui-check"], {
    input: JSON.stringify([{ startS: 30, endS: 38, kind: "funny", title: SUGGESTION, reason: "Seeded", rank: 3 }]),
    env: { ...process.env, ...profile, ...env },
  });
  return env;
}

const open = async (page: Page, id: string) => {
  // A click while the Library is read again can miss its row, which moves; the recording before it would pass for ready.
  await until("it to be the open one", async () => {
    if (!(await shows(page, recordingIsOpen(id)))) await page.click(recording(id));
    return shows(page, recordingIsOpen(id));
  });
  await until("the recording", () => recordingIsReady(page), 30_000);
};

const setTrack = async (page: Page, name: string, ...keys: string[]) => {
  await focusTrackSlider(page, name);
  for (const key of keys) await page.key(key);
};

type Levels = ReturnType<typeof trackLevels>;
const there = (db: number) => Math.abs(db + 18) < 3;
const gone = (db: number) => db < -60;
const say = (l: Levels) => JSON.stringify(l);

/** What the page says of the Tracks, set once there is a page. */
let states: () => Promise<string>;

async function listen(what: string, ok: (l: Levels) => boolean) {
  if (!canListen) return console.log(`--  not listened to (no PipeWire): ${what}`);
  await sleep(300);
  const before = await states();
  const levels = heardLevels();
  if (!ok(levels)) console.log(`the page before listening: ${before}\nand after: ${await states()}`);
  check(`${what}: ${say(levels)}`, ok(levels));
}
const all = (l: Levels) => Object.values(l).every(there);
const allButGame = (l: Levels) => gone(l.game) && [l.mic, l.voice, l.other].every(there);

/** Early sound shows from about 45 ms on, late sound from about 125 ms; a busy machine gets some more room. */
const isInTime = (ms: number) => ms > -125 && ms < 90;

/**
 * The middle one of ten looks, as a single one can be off by 50 ms. The app may need a few tries, as long as the video
 * runs. `rate`: the playback speed. A failure shows every try.
 */
const inTime = async (page: Page, what: string, rate = 1) => {
  const tries: number[][] = [];
  while (tries.length < 4 && !tries.at(-1)?.every(isInTime)) {
    await sleep(2_000);
    const looks: number[][] = [];
    for (let i = 0; i < 10; i++) {
      const look = await trackOffsets(page);
      if (!look) break;
      looks.push(look);
      await sleep(100);
    }
    if (looks.length < 10) break;
    tries.push([0, 1, 2, 3].map((track) => Math.round(looks.map((l) => l[track]).sort((x, y) => x - y)[5] / rate)));
  }
  const got = tries.map((t) => t.join(", ")).join(" ms, then ");
  check(`${what}, the Tracks are in time with the picture: ${got || "the video stopped at once"} ms`, !!tries.at(-1)?.every(isInTime));
};

/** Checks that the clip has the full Mix and every Track, alone and as loud as it was recorded. */
function checkTracks(what: string, clip: string) {
  const names = audioStreams(clip).join();
  check(`${what} has the Mix and the four Tracks: ${names}`, names === "Mix*,Game,Mic,Voice,Other");
  // The start of a joined clip, before its first crossfade.
  const mix = trackLevels(clip, 0, 2);
  check(`its Mix is the full one: ${say(mix)}`, all(mix));
  for (const [i, track] of (["game", "mic", "voice", "other"] as const).entries()) {
    const levels = trackLevels(clip, i + 1, 2);
    const alone = Object.entries(levels).every(([name, db]) => (name === track ? there(db) : gone(db)));
    check(`and its ${track} is there alone, at full level: ${say(levels)}`, alone);
  }
}

/** Exports what is between `from` and `to`, without what is between the times of `cut`. */
async function exportClip(page: Page, from: number, to: number, cut: number[] = []): Promise<string> {
  const before = existsSync(exportsDir) ? readdirSync(exportsDir) : [];
  await page.key("k");
  await seek(page, from);
  await page.key("i");
  await seek(page, to);
  await page.key("o");
  for (const t of cut) {
    await seek(page, t);
    await page.key("c");
  }
  await combo(page, CTRL, "e");
  const isNew = () => (existsSync(exportsDir) ? readdirSync(exportsDir) : []).find((f) => f.endsWith(".mp4") && !f.endsWith(".part.mp4") && !before.includes(f));
  const file = await until("the clip", isNew, 60_000);
  return join(exportsDir, file);
}

async function steps(page: Page) {
  states = () => trackStates(page);
  await until("the recordings", () => shows(page, recording(idOf(first))), 30_000);
  await catchTracks(page);
  await open(page, idOf(first));
  await seek(page, 5);
  await page.key(" ");
  await listen("a Recording plays the Mix", all);

  await page.click(button("Track volumes"));
  await until("the sliders", () => shows(page, trackSlider("Game")));
  check("they start at 100 %", (await trackSliderValues(page)).join() === "100,100,100,100");
  check("they say that they are for the preview only", (await trackVolumesNote(page)) === NOTE);
  await page.screenshot("sliders");
  await inTime(page, "once the sliders are open");
  await listen("all Tracks at 100 % sound like the Mix", all);

  await setTrack(page, "Game", KEYS.Home);
  await listen("with Game at 0 %, only its tone is gone", allButGame);
  await page.screenshot("game off");
  await setTrack(page, "Mic", ...Array<string>(5).fill(KEYS.PageDown));
  const mic = (await trackSliderValues(page))[1];
  await listen(`with Mic at ${mic} %, it is that much quieter`, (l) => gone(l.game) && Math.abs(l.mic + 18 - 40 * Math.log10(mic / 100)) < 3 && there(l.voice));
  await setTrack(page, "Mic", KEYS.End);

  // Off the slider, whose arrows are its own.
  await leaveFocus(page);
  await seek(page, 5);
  await page.key(" ");
  await page.key("l");
  await inTime(page, "at 2×", 2);
  await seek(page, 5);
  await page.key(" ");
  await page.key("l");
  await inTime(page, "at 4×", 4);
  await seek(page, 5);
  await page.key(" ");
  // WebKitGTK can leave a Track at the old speed then.
  await page.key("l");
  await page.key(KEYS.Left);
  await inTime(page, "back at 1× and a jump right after");
  await page.key(KEYS.Left);
  await inTime(page, "after a short jump back");
  await seek(page, 40);
  await page.key(" ");
  await inTime(page, "after a long jump");
  await listen("and there it is still the volume that was set", allButGame);
  await page.key("m");
  await listen("muted, nothing is heard", (l) => Object.values(l).every(gone));
  await page.key("m");
  await listen("and unmuted, the Tracks as before", allButGame);
  await dropTrackVolumes(page);
  await listen("a late report of an old silence doesn't silence them", allButGame);
  await page.key("k");
  await until("the video to stop", () => videoStandsStill(page));
  await listen("paused, nothing is heard", (l) => Object.values(l).every(gone));
  await page.key(ESC);
  check("Esc closes the sliders", !(await shows(page, trackSlider("Game"))));

  checkTracks("a clip exported with Game at 0 %", await exportClip(page, 10, 14));
  checkTracks("a joined one", await exportClip(page, 16, 26, [19, 22]));

  await page.click(tab("Highlights"));
  await page.click(highlightRow(SUGGESTION));
  await page.key("a");
  await until("the title field to take the focus", () => focusedTitle(page));
  await page.key(ENTER);
  await until("the highlight to be kept", async () => (await highlightRowByTitle(page, SUGGESTION))?.status === "kept", 60_000);
  checkTracks("a highlight approved with it", storedRecords(idOf(first))[0].clip!);
  await page.click(tab("Export"));

  // A change that isn't saved, then another Recording is opened.
  await page.click(button("Track volumes (changed)"));
  await setTrack(page, "Voice", KEYS.Home);
  await page.key(ESC);
  await open(page, idOf(second));
  await open(page, idOf(first));
  await page.click(button("Track volumes"));
  check("a change is forgotten when the Recording closes", (await trackSliderValues(page)).join() === "100,100,100,100");
  await setTrack(page, "Game", KEYS.Home);
  await page.key(ESC);
  await seek(page, 10);
  await page.key("i");
  await seek(page, 14);
  await page.key("o");
  // From the out point itself it would play on.
  await seek(page, 12);

  await page.click(button("Loop the selection"));
  await page.key(" ");
  await sleep(6_000);
  const at = await playheadSeconds(page);
  check(`the selection loops, at ${at} s`, at >= 9.5 && at <= 14.5);
  await inTime(page, "looping");
  await page.key("k");

  await open(page, idOf(second));
  await page.click(button("Track volumes"));
  check("another Recording opens at 100 %", (await trackSliderValues(page)).join() === "100,100,100,100");
  await setTrack(page, "Other", KEYS.Home);
  await page.click(button("Save as default"));
  type Stored = { trackVolumes?: { other: number }; youAre?: { name: string } };
  /** The app may be writing the file just then: read again. */
  const settings = () =>
    until("the settings file", async (): Promise<Stored | false> => {
      try {
        return JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")) as Stored;
      } catch {
        return false;
      }
    });
  await until("the default to be stored", async () => (await settings()).trackVolumes?.other === 0);
  check("“You are” is still set then", (await settings()).youAre?.name === YOU.name);
  await page.js(`return window.__TAURI_INTERNALS__.invoke("set_you_are", { person: null })`);
  await until("“You are” to be nobody", async () => !(await settings()).youAre);
  check("and the default volumes stay when that changes", (await settings()).trackVolumes?.other === 0);
  await page.key(ESC);
  await open(page, idOf(first));
  await page.click(button("Track volumes"));
  check("the next Recording opens with the saved volumes, and without the change made there before", (await trackSliderValues(page)).join() === "100,100,100,0");
  await page.key(ESC);

  // The 720p preview has its own copy of the Mix; the Tracks play beside it all the same.
  await page.js(`return window.__TAURI_INTERNALS__.invoke("set_preview_settings", { mode: "transcode", backend: null, cacheMb: 2000 })`);
  await open(page, idOf(second));
  await seek(page, 5);
  await page.click(trackVolumesButton);
  await setTrack(page, "Game", KEYS.Home);
  await leaveFocus(page);
  await page.key(" ");
  await listen("with the 720p preview, the Tracks are heard at their volumes", (l) => gone(l.game) && gone(l.other) && there(l.mic) && there(l.voice));
  await inTime(page, "with the 720p preview");
  await page.key(ESC);
  await page.key("k");
  await page.js(`return window.__TAURI_INTERNALS__.invoke("set_preview_settings", { mode: "auto", backend: null, cacheMb: 2000 })`);

  // Being written, then trimmed, while it is open. "Other" is off by default by now.
  growing.age("recording");
  await page.click(button("Refresh the recordings"));
  await open(page, idOf(growing));
  await page.click(trackVolumesButton);
  await setTrack(page, "Game", KEYS.Home);
  await leaveFocus(page);
  const onlyMicAndVoice = (l: Levels) => gone(l.game) && gone(l.other) && there(l.mic) && there(l.voice);
  const refreshed = async (length: string) => {
    await page.click(button("Refresh the recordings"));
    await until(`the length ${length}`, async () => (await lengthText(page)).includes(length), 60_000);
    await until("its video", () => recordingIsReady(page), 60_000);
    // A click outside the player's column closed the sliders.
    await page.click(trackVolumesButton);
  };
  // Enough of it for the tries of `inTime` on a busy machine: the video has to run for each.
  growing.append(10);
  growing.age("recording");
  await refreshed("1:39");
  check("after Refresh its volumes are as they were set", (await trackSliderValues(page)).join() === "0,100,100,0");
  await clickTimeline(page, 70, 99);
  await leaveFocus(page);
  await page.key(" ");
  await inTime(page, "in new footage");
  await clickTimeline(page, 70, 99);
  await page.key(" ");
  await listen("in new footage, the Tracks are heard at their volumes", onlyMicAndVoice);
  await clickTimeline(page, 96, 99);
  await page.key(" ");
  await until("the recording to end", () => videoStandsStill(page), 30_000);
  await page.key(" ");
  const playsFromStart = async () => !(await videoStandsStill(page)) && (await playheadSeconds(page)) < 8;
  await until("it to play from the start again", playsFromStart, 30_000).catch(async (e) => {
    console.log(await states());
    throw e;
  });
  await inTime(page, "played again from the start");
  await listen("and from there they are heard", onlyMicAndVoice);
  await clickTimeline(page, 62, 99);
  growing.trim(6);
  await clickTimeline(page, 5, 99);
  await page.key(" ");
  await inTime(page, "behind footage deleted since");
  await listen("and there they are heard", onlyMicAndVoice);
  await page.key("k");
  // Trimming leaves it finished, so its newest chunk counts too.
  await refreshed("1:24");
  await clickTimeline(page, 2, 84);
  await page.key(" ");
  await inTime(page, "after Refresh, with other times");
  await listen("and there they are heard", onlyMicAndVoice);
  await page.key(ESC);

  // WebKitGTK's window could lock up when a player opens in the middle; now five open at once, as "Other" is off.
  for (let i = 0; i < 12; i++) {
    await open(page, idOf(i % 2 ? first : second));
    await seek(page, 30 + i);
    await page.key(" ");
  }
  await listen("after opening twelve in a row, the Tracks are heard", (l) => gone(l.other) && [l.game, l.mic, l.voice].every(there));
  await page.key("k");

  await open(page, idOf(broken));
  await until("the message", () => shows(page, toast(NO_TRACKS)), 30_000);
  check("it promises nothing about clips", !(await shows(page, toast("Clips"))));
  await seek(page, 5);
  await page.key(" ");
  await listen("a Recording whose Tracks can't be played plays the Mix", all);
  await page.click(trackVolumesButton);
  check("and the sliders say the same", (await trackVolumesNote(page)) === NO_TRACKS);
  await page.screenshot("cannot be played");
  await page.key(ESC);
  await page.key("k");

  for (const [name, id] of [["an unknown format", idOf(unknown)], ["Steam's", `111111111/bg/${STEAM}`]]) {
    await open(page, id);
    check(`a recording of ${name} has no Track sliders`, !(await shows(page, trackVolumesButton)));
    await seek(page, 5);
    await page.key(" ");
    await listen("and plays its one sound, whatever the defaults", all);
    await page.click(tab("Export"));
    const clip = await exportClip(page, 10, 14);
    check(`and exports it: ${say(trackLevels(clip))}`, all(trackLevels(clip)) && audioStreams(clip).length === 1);
  }
  type Log = { clips: { hasTracks: boolean; tracks?: unknown }[] };
  const logs = readdirSync(join(dataDir, "exports")).map((f) => JSON.parse(readFileSync(join(dataDir, "exports", f), "utf8")) as Log);
  const clips = logs.flatMap((l) => l.clips);
  check("no clip's record holds volumes", clips.length === 4 && clips.every((c) => c.tracks === undefined));
  check("and the two of the Nightcap Recording say that they have Tracks", clips.filter((c) => c.hasTracks).length === 2);
}

await withApp(steps, { seed });
