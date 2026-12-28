// Clips from Nightcap Recordings with a Track that can't be read: an export, a joined one and an approved
// Suggestion have the Mix alone, and the app says why. The same export again finds the clip that is there.
//
//   (cd src-tauri && cargo build --workspace) && node scripts/ui-check-mix-alone.ts [--visible]

import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { approveByKeys, exportClip, suggest } from "./ui-cutting.ts";
import { type Page, check, combo, CTRL, dataDir, runDir, sleep, storedRecords, until, withApp } from "./ui-driver.ts";
import { recording, shows, tab, toast, toastTexts } from "./ui-finders.ts";
import { idOf, lanesProfile, makeAt, open, screenshotThemes } from "./ui-lanes.ts";
import { type NightcapRecording, audioStreams, trackLevels } from "./ui-nightcap.ts";

const exportsDir = join(runDir, "exports");
const SUGGESTION = "A moment on the Mix";
const TOLD = "has only the Mix, because a Track of the recording couldn't be read.";
/** Its Voice can't be read at all. */
let noVoice: NightcapRecording;
/** Its Mic has a broken chunk from 21 to 24 s, and one is missing from 45 to 48 s. */
let holes: NightcapRecording;

function seed(): NodeJS.ProcessEnv {
  noVoice = makeAt(10, "No voice", 18);
  writeFileSync(join(noVoice.dir, "init-stream4.m4s"), "nothing to play");
  holes = makeAt(20, "Holes", 19);
  writeFileSync(join(holes.dir, "chunk-stream3-00008.m4s"), "nothing to play");
  rmSync(join(holes.dir, "chunk-stream3-00016.m4s"));
  const env = lanesProfile();
  suggest(idOf(noVoice), env, SUGGESTION, 30, 38);
  return env;
}

const clips = () => (existsSync(exportsDir) ? readdirSync(exportsDir) : []).filter((f) => f.endsWith(".mp4") && !f.endsWith(".part.mp4"));
const told = async (page: Page) => (await toastTexts(page)).filter((t) => t.includes(TOLD));
const quiet = (page: Page) => until("the toasts to go", async () => (await toastTexts(page)).length === 0, 20_000);

function checkMix(what: string, clip: string) {
  const levels = trackLevels(clip, 0, 2);
  const full = Object.values(levels).every((db) => Math.abs(db + 18) < 3);
  check(`${what} has one sound, the full Mix: ${JSON.stringify(levels)}`, audioStreams(clip).length === 1 && full);
}

async function steps(page: Page) {
  await until("the recordings", () => shows(page, recording(idOf(noVoice))), 30_000);
  await open(page, idOf(noVoice));
  await page.click(tab("Export"));
  await quiet(page);
  const clip = await exportClip(page, exportsDir, 10, 14);
  await until("the message", async () => (await told(page)).length === 1);
  check(`an export says why it has only the Mix: ${(await told(page)).join()}`, (await told(page))[0].includes("No voice"));
  checkMix("it", clip);
  await screenshotThemes(page, "export ");
  await quiet(page);

  // The selection is still there.
  await combo(page, CTRL, "e");
  await until("the answer", () => shows(page, toast("Already exported as")));
  await sleep(1_000);
  check("the same export again finds the clip that is there", clips().length === 1);
  await quiet(page);

  await page.click(tab("Highlights"));
  await approveByKeys(page, SUGGESTION);
  await until("the message", async () => (await told(page)).length === 1);
  check("approving says so too, and that it is approved", (await told(page))[0].includes(SUGGESTION) && (await shows(page, toast(`Approved “${SUGGESTION}”`))));
  await page.screenshot("approved");
  checkMix("the highlight's clip", storedRecords(idOf(noVoice))[0].clip!);

  await open(page, idOf(holes));
  await page.click(tab("Export"));
  await quiet(page);
  const whole = await exportClip(page, exportsDir, 4, 8);
  await sleep(1_000);
  check(`away from the damage, a clip has its Tracks: ${audioStreams(whole).join()}`, audioStreams(whole).length === 5 && (await told(page)).length === 0);
  checkMix("a joined clip with the broken chunk in its last segment", await exportClip(page, exportsDir, 10, 23, [14, 19]));
  await until("the message", async () => (await told(page)).length === 1);
  await quiet(page);
  checkMix("a clip where a chunk is missing", await exportClip(page, exportsDir, 44, 49));
  await until("the message", async () => (await told(page)).length === 1);

  type Log = { clips: { sound: string }[] };
  const logs = readdirSync(join(dataDir, "exports")).map((f) => JSON.parse(readFileSync(join(dataDir, "exports", f), "utf8")) as Log);
  const logged = logs.flatMap((l) => l.clips);
  const [withTracks, without] = [logged.filter((c) => c.sound === "tracks"), logged.filter((c) => c.sound === "tracksUnreadable")];
  check("the Clip ledger says which have Tracks", withTracks.length === 1 && without.length === 3 && logged.length === 4);
}

await withApp(steps, { seed });
