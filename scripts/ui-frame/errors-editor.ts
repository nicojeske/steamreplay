// What a failure says in the clip editor and the settings: one sentence without the server's answer, and Copy for
// that answer. Failed uploads are in `errors.ts`.

import type { FireshareMock } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, RECORDING_ID, check, until, combo, CTRL, ENTER, ESC } from "../ui-driver.ts";
import { RAW, broken, errorChecks } from "../ui-errors.ts";
import {
  button,
  buttonIn,
  clipWords,
  copyBeside,
  pageText,
  recording,
  recordingIsReady,
  reviewChip,
  serverField,
  settingsText,
  shows,
  transcript,
} from "../ui-finders.ts";
import { approve } from "../ui-review.ts";

const TITLE = "First seeded moment";
const CONTEXT = "GET /api/clips/*/context";
const CORRECTION = "PUT /api/clips/*/correction";

async function steps(page: Page, fireshare: FireshareMock) {
  const { see, nothingRaw, copies, openSettings, pictures } = errorChecks(page);
  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  await approve(page, TITLE);

  const loads = fireshare.answer(CONTEXT, broken(500));
  await page.resize(960, 600);
  await page.click(reviewChip(TITLE));
  const loadError = "Fireshare had an error (500).";
  await copies("beside a transcript that did not load", copyBeside(loadError), loadError, "HTTP 500", RAW);
  await nothingRaw("in the clip editor");
  await pictures("transcript failed 960x600");
  loads();
  await page.click(button("Retry"));
  await see("the transcript", transcript("knap"));

  const saves = fireshare.answer(CORRECTION, broken(502));
  await page.key("j");
  await until("the unsure word to be selected", async () => (await clipWords(page)).some((w) => w.selected && w.text === "knap"));
  await page.key(ENTER);
  for (const letter of "knapp") await page.key(letter);
  await page.key(ENTER);
  const unsaved = "Not saved: Fireshare had an error (502).";
  await copies("beside an edit that was not saved", copyBeside(unsaved), unsaved, "HTTP 502", RAW);
  await nothingRaw("after a failed save");
  await pictures("not saved 960x600");
  saves();
  await until("the edit to be saved by itself", async () => !(await pageText(page)).includes("Not saved"), 70_000);
  console.log("ok  an edit that met an error of the server is sent again by itself");
  await page.key(ESC);
  await page.key(ESC);

  const settings = async (words: string) => until(`the settings to say "${words}"`, async () => (await settingsText(page)).replace(/\s+/g, " ").includes(words));
  const connectTo = async (address: string) => {
    await page.click(serverField);
    await combo(page, CTRL, "a");
    for (const letter of address) await page.key(letter);
    await page.click(buttonIn("Settings", "Connect"));
  };
  await openSettings("Fireshare");
  await settings("Connected as");
  await connectTo("https://clips example");
  await settings("Enter the server's address, such as https://clips.example.com.");
  check("a sentence that says it all has no Copy", !(await shows(page, copyBeside("Enter the server's address"))));
  const starts = fireshare.answer("POST /api/connect/start", broken(500));
  await connectTo(`${fireshare.url}/`);
  await settings("Fireshare had an error (500).");
  await nothingRaw("in the settings");
  await copies("in the settings", copyBeside("Fireshare had an error (500)."), "Fireshare had an error (500).", "HTTP 500", RAW, "/api/connect/start");
  await page.screenshot("connecting failed 960x600");
  starts();
}

export default { fireshare: { tags: [], games: [] }, steps } satisfies Part;
