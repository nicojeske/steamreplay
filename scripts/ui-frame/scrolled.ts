// Panels whose content scrolls: every button in sight can still be clicked, also at the right edge,
// where the scrollbar is.

import { type FireshareMock, sampleTranscript } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, RECORDING_ID, check, moreRecordings, until, ENTER, ESC } from "../ui-driver.ts";
import {
  button,
  coveredControls,
  cutOffControls,
  divider,
  exportClipButton,
  finishedJobTexts,
  focusedTitle,
  highlightRow,
  jobButton,
  jobRow,
  panelSize,
  recording,
  recordingIsReady,
  reviewChip,
  reviewEntry,
  rowButton,
  scrollRoom,
  seer,
  selectedHighlightRow,
  shows,
  tab,
  transcript,
  watchToastScrollbar,
} from "../ui-finders.ts";

const [FIRST, SECOND] = ["First seeded moment", "Second seeded moment"];
const RIGHT = "Highlights and Moments";
const LOWER = "Export and Info";
/** The height of a panel that shows only its title line. */
const FOLDED = 30;

/** The sample's words over and over, so that the turns don't fit the panel. */
function longTranscript() {
  const sample = sampleTranscript();
  return { ...sample, words: Array.from({ length: 40 }, (_, i) => sample.words.map((w) => ({ ...w, start: (w.start + i * 3.5) / 20, end: (w.end + i * 3.5) / 20 }))).flat() };
}

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  const approve = async (title: string) => {
    await page.click(highlightRow(title));
    await until(`"${title}" to be selected`, async () => (await selectedHighlightRow(page))?.title.includes(title));
    await page.key("a");
    await until("the picker", () => focusedTitle(page));
    await page.key(ENTER);
    await page.key(ENTER);
  };
  const problems: string[] = [];
  const allClickable = async (panel: string, list = panel) => {
    check(`${list} scrolls`, (await scrollRoom(page, panel)) > 0);
    const covered = await coveredControls(page, panel);
    if (covered.length > 0) problems.push(`${list}: ${[...new Set(covered)].join(", ")}`);
    const cut = await cutOffControls(page);
    if (cut.length > 0) problems.push(`the edge of ${list}: ${[...new Set(cut)].join(", ")}`);
  };

  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  await page.click(tab("Highlights"));
  const toastsSeen = await watchToastScrollbar(page);
  await approve(FIRST);
  await see("the first clip to await its review", highlightRow(FIRST, "Awaiting review"));
  const { frames, scrollbar } = await toastsSeen();
  check("a toast that comes in shows no scrollbar", frames > 10 && scrollbar === 0);
  await page.click(reviewChip(FIRST));
  await see("its transcript", transcript("knap"));
  await allClickable("Transcript");
  await page.screenshot("transcript scrolls");

  await page.key(ESC);
  await until("the recording again", () => recordingIsReady(page));
  await page.click(tab("Jobs"));
  await page.drag(divider("Resize Jobs"), 0, 150);
  // A finished export below the running upload: together they are higher than the smallest panel.
  await page.click(highlightRow(SECOND));
  await until("the second suggestion to be selected", async () => (await selectedHighlightRow(page))?.title.includes(SECOND));
  await page.click(exportClipButton);
  await until("the finished export", async () => (await finishedJobTexts(page)).length === 1, 30_000);
  const free = fireshare.answer("POST /api/upload/token/chunked", { delayMs: 20_000 });
  await approve(SECOND);
  await see("the second upload to run", jobRow(SECOND, "uploading"));
  await allClickable("Jobs");
  await page.screenshot("jobs scroll");
  // WebDriver refuses to click a button whose middle is covered.
  await page.click(jobButton(SECOND, "Cancel")).catch(() => {});
  const gone = await until("the job to go", async () => !(await shows(page, jobRow(SECOND, "uploading"))), 3_000).catch(() => false);
  free();
  if (!gone) problems.push("Jobs: a click on Cancel does nothing");

  // The other lists, in a low window and as narrow as the columns get.
  await page.resize(1440, 600);
  await page.drag(divider("Resize the left column"), -200, 0);
  await page.drag(divider("Resize the right column"), 200, 0);
  await until("the narrowest columns", async () => (await panelSize(page, "Jobs"))?.width === 220 && (await panelSize(page, RIGHT))?.width === 300);
  if (gone) await page.click(rowButton(SECOND, "Upload"));
  await page.click(tab("To review"));
  await see("both clips to await their review", reviewEntry(SECOND));
  await allClickable("Jobs", "To review");
  const remove = moreRecordings(6);
  try {
    await page.click(button("Refresh the recordings"));
    await until("the Library to scroll", async () => (await scrollRoom(page, "Library")) > 0);
    await allClickable("Library");
  } finally {
    remove();
  }
  if ((await panelSize(page, LOWER))?.height === FOLDED) await page.click(button("Unfold the panel"));
  await page.drag(divider("Resize Export"), 0, -120);
  await page.click(highlightRow(SECOND));
  await allClickable(RIGHT, "Highlights");
  await page.screenshot("narrow lists scroll");
  await page.click(tab("Moments"));
  await allClickable(RIGHT, "Moments");
  await page.drag(divider("Resize Export"), 0, 200);
  await allClickable(LOWER, "Export");
  await page.screenshot("moments scroll");

  check(`every button in a panel that scrolls can be clicked${problems.length > 0 ? `, but something covers ${problems.join("; ")}` : ""}`, problems.length === 0);
}

export default { fireshare: { tags: [], games: [], uploadedClip: () => ({ transcript: longTranscript() }) }, steps } satisfies Part;
