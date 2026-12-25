// What a failed upload says: one sentence without the server's answer, and Copy for that answer, in the toast,
// Jobs and the picker; and the status bar, which tells a Fireshare that fails from one that doesn't answer.
// The clip editor and the settings are in `errors-editor.ts`.

import type { FireshareMock } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, RECORDING_ID, check, until, ENTER } from "../ui-driver.ts";
import { RAW, broken, errorChecks } from "../ui-errors.ts";
import {
  copyBeside,
  cutOffControls,
  divider,
  focusedTitle,
  highlightRow,
  jobButton,
  jobRow,
  panelSize,
  pickerText,
  railIcon,
  recording,
  recordingIsReady,
  selectedHighlightRow,
  statusItem,
  toast,
  toastButton,
} from "../ui-finders.ts";

const TITLE = "First seeded moment";
const OPTIONS = "GET /api/upload/token/options";
const CHUNKS = "POST /api/upload/token/chunked";

async function steps(page: Page, fireshare: FireshareMock) {
  const { see, nothingRaw, copies, pictures } = errorChecks(page);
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
}

export default { fireshare: { tags: [], games: [] }, steps } satisfies Part;
