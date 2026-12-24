// What a failure says: one sentence without the server's answer, and Copy for that answer, in the
// toast, Jobs, the picker, the clip editor and the settings; and the status bar, which tells a
// Fireshare that fails from one that doesn't answer.

import type { FireshareMock } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, RECORDING_ID, check, clipboard, ownClipboard, sleep, until, combo, CTRL, ENTER, ESC } from "../ui-driver.ts";
import {
  button,
  buttonIn,
  clipWords,
  copyBeside,
  cutOffControls,
  dialog,
  divider,
  focusedTitle,
  goner,
  highlightRow,
  jobButton,
  jobRow,
  pageText,
  panelSize,
  pickerText,
  railIcon,
  recording,
  recordingIsReady,
  reviewChip,
  seer,
  selectedHighlightRow,
  serverField,
  settingsTab,
  settingsText,
  shows,
  statusItem,
  themeButton,
  toast,
  toastButton,
  transcript,
} from "../ui-finders.ts";

const TITLE = "First seeded moment";
const OPTIONS = "GET /api/upload/token/options";
const CHUNKS = "POST /api/upload/token/chunked";
const CONTEXT = "GET /api/clips/*/context";
const CORRECTION = "PUT /api/clips/*/correction";
/** What the server's answer holds and no surface may show. */
const RAW = "Traceback";
const broken = (status: number) => ({ status, body: `<html><title>Error</title><pre>${RAW}: boom</pre></html>` });

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  const gone = goner(page);
  const nothingRaw = async (where: string) => {
    const text = await pageText(page);
    check(`no answer and no request address shows ${where}`, !text.includes(RAW) && !text.includes("/api/"));
  };
  /** Presses `copy`, which copies `sentence` and then details with all of `details`. */
  const copies = async (where: string, copy: string, sentence: string, ...details: string[]) => {
    await see(`Copy ${where}`, copy);
    if (!ownClipboard()) return console.log(`skipped: what Copy copies ${where} needs wl-clipboard and a headless KWin`);
    await page.click(copy);
    const copied = await until(`the error ${where} on the clipboard`, () => {
      const text = clipboard("text/plain");
      return text?.startsWith(`${sentence}\n\n`) ? text : null;
    });
    check(`Copy ${where} gives the sentence and the details`, details.every((d) => copied.includes(d)));
  };
  const openSettings = async (section: string) => {
    await combo(page, CTRL, ",");
    await see("the settings", dialog("Settings"));
    await sleep(300); // They move in, and a click could hit the section next to it.
    await page.click(settingsTab(section));
  };
  const theme = async (name: "Dark" | "Light") => {
    await openSettings("General");
    await page.click(themeButton(name));
    await page.key(ESC);
    await gone("the settings", dialog("Settings"));
    await sleep(300); // They fade out.
  };
  const pictures = async (name: string) => {
    await page.screenshot(`${name} dark`);
    await theme("Light");
    await page.screenshot(`${name} light`);
    await theme("Dark");
  };

  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  const width = (await panelSize(page, "Jobs"))?.width ?? 0;
  await page.drag(divider("Resize the left column"), 220 - width, 0);
  await until("the left column to be 220 px wide", async () => (await panelSize(page, "Jobs"))?.width === 220);

  const optionsWork = fireshare.answer(OPTIONS, broken(502));
  const uploadWorks = fireshare.answer(CHUNKS, broken(500));
  await page.click(highlightRow(TITLE));
  await until("the suggestion to be selected", async () => (await selectedHighlightRow(page))?.title.includes(TITLE));
  await page.key("a");
  await until("the picker to say why there are no people", async () => (await pickerText(page))?.replace(/\s+/g, " ").includes("Could not load the people: Fireshare had an error (502). Approving works"));
  await see("the status bar to say that Fireshare failed", statusItem("Fireshare had an error"));
  await page.screenshot("people failed");
  optionsWork();
  await until("the picker", () => focusedTitle(page));
  await page.key(ENTER);
  await page.key(ENTER);

  const failed = `Could not upload “${TITLE}”: Fireshare had an error (500).`;
  const inRow = "Could not upload: Fireshare had an error (500).";
  await see("the toast to name the clip", toast(failed));
  await see("its row to say the same without the name", jobRow(TITLE, inRow));
  await nothingRaw("after a failed upload");
  await page.screenshot("upload failed");
  await copies("in the toast", toastButton(failed, "Copy"), failed, "HTTP 500", RAW, "/api/upload/token/chunked");
  await copies("in the row", copyBeside(inRow), inRow, "HTTP 500", RAW, "/api/upload/token/chunked");
  await page.resize(960, 600);
  const cut = await cutOffControls(page);
  check(`no control is cut off at 960×600${cut.length > 0 ? `: ${cut.join(", ")}` : ""}`, cut.length === 0);
  await page.click(railIcon("Jobs", false));
  await see("the row in the floating Jobs", jobRow(TITLE, inRow));
  await pictures("upload failed 960x600");
  await page.resize(1440, 900);

  uploadWorks();
  const answers = fireshare.answer(CHUNKS, { drop: true });
  await page.click(jobButton(TITLE, "Retry"));
  await see("the row to say that no answer came", jobRow(TITLE, "Could not upload: Fireshare can't be reached."));
  await see("the status bar to say so, too", statusItem("Fireshare not reachable"));
  await nothingRaw("without an answer");
  answers();
  const refuse = fireshare.answer(CHUNKS, { status: 413, body: broken(413).body });
  await page.click(jobButton(TITLE, "Retry"));
  await see("the row to say that the file is too large", jobRow(TITLE, "Could not upload: The file is too large for the server (413)."));
  await see("the refusal to leave Fireshare connected", statusItem("Fireshare connected"));
  await page.resize(960, 600);
  await page.click(railIcon("Jobs", false));
  await see("the row in the floating Jobs", jobRow(TITLE, "(413)."));
  await pictures("too large 960x600");
  await page.resize(1440, 900);
  refuse();
  await page.click(jobButton(TITLE, "Retry"));
  await see("the upload to await its review", highlightRow(TITLE, "Awaiting review"));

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
