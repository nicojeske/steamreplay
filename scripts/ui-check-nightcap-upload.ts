// An upload of a Clip with Tracks says who is on its Mic: a Nightcap recording, "You are" chosen in the
// settings, and a fake Fireshare. For an export whose upload first fails on the options and is retried,
// and for an approved highlight.
//
//   (cd src-tauri && cargo build --workspace) && node scripts/ui-check-nightcap-upload.ts [--visible]

import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { mockFireshare } from "./fireshare-mock.ts";
import { seek } from "./ui-cutting.ts";
import { type Page, bin, check, combo, CTRL, dataDir, ENTER, ESC, profile, runDir, until, withApp, withFakeOpeners } from "./ui-driver.ts";
import {
  chooseYouAre,
  dialog,
  dialogSubmit,
  focusedTitle,
  goner,
  highlightRow,
  jobButton,
  jobRow,
  recording,
  recordingIsReady,
  seer,
  selectedHighlightRow,
  settingsTab,
  shows,
  uploadRangeText,
  youAre,
} from "./ui-finders.ts";
import { type NightcapRecording, audioStreams, makeNightcap, pointAt } from "./ui-nightcap.ts";

const nightcapRoot = join(runDir, "nightcap");
const exportsDir = join(runDir, "exports");
const SUGGESTION = "Seeded moment";
/** The game, which the job of the exported selection is called after. */
const GAME = "My Shortcut";
const OPTIONS = "GET /api/upload/token/options";
let made: NightcapRecording;
const id = () => `nightcap/bg/${basename(made.dir)}`;

const fireshare = await mockFireshare({ games: [], tags: [] });

function seed(): NodeJS.ProcessEnv {
  // 60 s: `seek` counts on that length.
  made = makeNightcap(nightcapRoot, { game: GAME, chunks: 20, width: 640, height: 360 });
  pointAt(nightcapRoot);
  mkdirSync(dataDir, { recursive: true });
  const settings = { exportDirOverride: exportsDir, fireshareUrl: fireshare.url, fireshareToken: fireshare.token };
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify(settings));
  const env = { HOME: join(runDir, "home"), PATH: withFakeOpeners() };
  execFileSync(bin("steamreplay-cli"), ["highlights", "suggest", "--recording", id(), "--model", "ui-check"], {
    input: JSON.stringify([{ startS: 15, endS: 21, kind: "funny", title: SUGGESTION, reason: "Seeded by ui-check", rank: 3 }]),
    env: { ...process.env, ...profile, ...env },
  });
  return env;
}

/** Waits for upload number `n` and checks that it names Ben, who is Person 2. */
async function namesBen(what: string, n: number) {
  const upload = await until(`the upload of ${what}`, () => fireshare.uploads[n - 1], 60_000);
  check(`${what} names Person ${upload.recorderId} on its Mic`, upload.recorderId === "2");
}

async function steps(page: Page) {
  const see = seer(page);
  const gone = goner(page);
  await see("the recording", recording(id()));
  await page.click(recording(id()));
  await until("the recording", () => recordingIsReady(page), 30_000);

  await combo(page, CTRL, ",");
  await see("the settings", dialog("Settings"));
  await page.click(settingsTab("Fireshare"));
  await until("the Persons to be offered", async () => (await youAre(page))?.offered.includes("Ben"));
  await chooseYouAre(page, "Ben");
  await until("Ben to be chosen", async () => (await youAre(page))?.chosen === "Ben");
  await page.key(ESC);
  await gone("the settings", dialog("Settings"));

  await seek(page, 4);
  await page.key("i");
  await seek(page, 10);
  await page.key("o");
  await combo(page, CTRL, "e");
  await until("the upload dialog", () => uploadRangeText(page));
  // Only the job reads the options from here on: the dialog has its own already.
  await see("its button", dialogSubmit);
  fireshare.answer(OPTIONS, { status: 500, body: { error: "The database is locked." } }, { times: 1 });
  await page.click(dialogSubmit);
  await until("the upload to stay with its message", () => shows(page, jobRow(GAME, "Fireshare had an error (500).")), 60_000);
  check("nothing was uploaded without the Person", fireshare.uploads.length === 0);
  const files = readdirSync(exportsDir).filter((f) => f.endsWith(".mp4"));
  const streams = files.length === 1 ? audioStreams(join(exportsDir, files[0])).join() : "";
  check(`the exported clip stays, with its Tracks: ${streams}`, streams === "Mix*,Game,Mic,Voice,Other");
  await page.screenshot("upload failed");
  await page.click(jobButton(GAME, "Retry"));
  // It asks again what to send.
  await see("the dialog of the retry", dialogSubmit);
  await page.click(dialogSubmit);
  await namesBen("the retried export", 1);

  await page.click(highlightRow(SUGGESTION));
  await until("the suggestion to be selected", async () => (await selectedHighlightRow(page))?.title === SUGGESTION);
  await page.key("a");
  await until("the picker", () => focusedTitle(page));
  // Past the title, then past the people.
  await page.key(ENTER);
  await page.key(ENTER);
  await namesBen("the approved highlight", 2);
}

await withApp(steps, { fireshare, seed });
