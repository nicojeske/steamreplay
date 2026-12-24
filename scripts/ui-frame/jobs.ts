// The Jobs panel: a refused upload stays with Retry, one under way can be cancelled, an export
// finishes there and is cleared for good, and its icon and divider.

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { FireshareMock } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { ENTER } from "../ui-cutting.ts";
import { type Page, RECORDING_ID, check, dataDir, runDir, storedRecords, until } from "../ui-driver.ts";
import {
  button,
  divider,
  exportClipButton,
  finishedJobTexts,
  focusedTitle,
  highlightRow,
  jobButton,
  jobRow,
  jobsBadge,
  jobsText,
  panelSize,
  railIcon,
  recording,
  recordingIsReady,
  selectedHighlightRow,
  shows,
  tab,
  toast,
  toastTexts,
} from "../ui-finders.ts";

const TITLE = "First seeded moment";
const EMPTY = "No jobs yet. Exports and uploads show up here.";
const CHUNKS = "POST /api/upload/token/chunked";

async function steps(page: Page, fireshare: FireshareMock) {
  const see = (what: string, xpath: string) => until(what, () => shows(page, xpath), 30_000);
  const isEmpty = () => until("the empty Jobs panel", async () => (await jobsText(page)).trim() === EMPTY);
  const stored = () => storedRecords().find((r) => r.title === TITLE);

  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  await isEmpty();
  check("without jobs there is nothing to clear, and no number on the icon", !(await shows(page, button("Clear finished"))) && (await jobsBadge(page)) === null);
  check("Jobs is 190 px high by default", (await panelSize(page, "Jobs"))?.height === 190);

  const accept = fireshare.answer(CHUNKS, { status: 400, body: { error: "The disk is full." } });
  await page.click(highlightRow(TITLE));
  await until("the suggestion to be selected", async () => (await selectedHighlightRow(page))?.title.includes(TITLE));
  await page.key("a");
  await until("the picker", () => focusedTitle(page));
  await page.key(ENTER);
  await page.key(ENTER);
  await see("the refused upload to stay with its message", jobRow(TITLE, "Highlight", "The disk is full."));
  check("the icon says 1 failed", (await jobsBadge(page)) === "1 failed");
  check("and a toast offers Retry", await shows(page, `${toast("The disk is full.")}//button[.="Retry"]`));
  await page.screenshot("job failed");

  accept();
  const fast = fireshare.answer(CHUNKS, { delayMs: 20_000 });
  await page.click(jobButton(TITLE, "Retry"));
  await see("Retry to upload again", jobRow(TITLE, "uploading"));
  check("the icon counts it", (await jobsBadge(page)) === "1 waiting or running");
  await page.screenshot("job running");
  await page.click(jobButton(TITLE, "Cancel"));
  await isEmpty();
  fast();
  check("a cancelled upload leaves the highlight kept, without a link", stored()?.status === "kept" && !stored()?.fireshareUrl);

  await page.click(highlightRow("Second seeded moment"));
  await until("the second suggestion to be selected", async () => (await selectedHighlightRow(page))?.title.includes("Second seeded moment"));
  await page.click(tab("Export"));
  const before = (await toastTexts(page)).length;
  await page.click(exportClipButton);
  const [row] = await until("the finished export", async () => ((await finishedJobTexts(page)).length === 1 ? finishedJobTexts(page) : null), 30_000);
  check(`its row says how long the clip is: ${row}`, row.includes("8.0 s"));
  check("no toast says so", (await toastTexts(page)).length <= before);
  const files = () => readdirSync(join(runDir, "exports")).filter((f) => f.endsWith(".mp4"));
  const [file] = files();
  await see("its actions", jobButton(file, "Show in folder"));
  await page.screenshot("job finished");

  // Without a recording open: Jobs is there all the same, and no second laughter analysis fills the memory.
  const restart = async () => {
    await page.js(`localStorage.setItem("ui.v2", JSON.stringify({ ...JSON.parse(localStorage.getItem("ui.v2")), lastSessionId: null }))`);
    await page.reload();
    await see("the Library after a reload", recording(RECORDING_ID));
  };
  await restart();
  await see("the export among the recent ones after a restart", jobRow(file, "8.0 s"));
  await page.click(button("Clear finished"));
  await isEmpty();
  await restart();
  await isEmpty();
  check("Clear finished is for good; the clip and its log stay", files().length === 1 && existsSync(join(dataDir, "exports")));

  await page.drag(divider("Resize Jobs"), 0, -60);
  await until("Jobs to be 250 px high", async () => (await panelSize(page, "Jobs"))?.height === 250);
  await page.click(railIcon("Library"));
  await until("Jobs to have the column alone", async () => ((await panelSize(page, "Jobs"))?.height ?? 0) > 500);
  await page.click(railIcon("Jobs", true));
  await until("the column to go", async () => (await panelSize(page, "Jobs")) === null);
  await page.screenshot("left side closed");
  await page.click(railIcon("Jobs", false));
  await until("Jobs to be back", () => panelSize(page, "Jobs"));
  console.log("ok  the icon hides and shows the panel, the divider resizes it");
}

export default { fireshare: { tags: [], games: [] }, steps } satisfies Part;
