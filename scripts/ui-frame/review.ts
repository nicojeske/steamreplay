// To review and the status bar: the clips waiting for a review with their count, and what the bar
// says of Fireshare, the analysis and the jobs, with a click on each.

import { rmSync } from "node:fs";
import type { FireshareMock } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, RECORDING_ID, check, storedRecords, until, ENTER, ESC } from "../ui-driver.ts";
import {
  activeTabs,
  clipVideoShows,
  focusedTitle,
  highlightRow,
  jobButton,
  jobRow,
  jobsTabs,
  jobsText,
  panelSize,
  railIcon,
  recording,
  recordingIsReady,
  reviewEntry,
  reviewInFireshare,
  selectedHighlightRow,
  settingsSection,
  shows,
  statusItem,
  statusText,
  tab,
  transcript,
  seer,
  goner,
} from "../ui-finders.ts";

const [FIRST, SECOND] = ["First seeded moment", "Second seeded moment"];
const CHUNKS = "POST /api/upload/token/chunked";
const STATES = "POST /api/clips/review-states";

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  const gone = goner(page);
  const tabs = (...names: string[]) => until(`the tabs ${names.join(", ")}`, async () => (await jobsTabs(page)).join() === names.join(), 30_000);
  const approve = async (title: string) => {
    await page.click(highlightRow(title));
    await until(`"${title}" to be selected`, async () => (await selectedHighlightRow(page))?.title.includes(title));
    await page.key("a");
    await until("the picker", () => focusedTitle(page));
    await page.key(ENTER);
    await page.key(ENTER);
  };

  await see("Fireshare's state", statusItem("Fireshare connected"));
  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  // It shows after a moment, so that an analysis that is done at once doesn't flicker.
  await until("the analysis in the status bar", async () => (await statusText(page)).includes("Finding laughs"));
  await page.click(statusItem("Finding laughs"));
  await until("Moments", async () => (await activeTabs(page))[0] === "Moments");
  console.log("ok  the status bar shows the analysis, and a click opens Moments");
  await page.click(tab("Highlights"));

  await page.click(tab("To review"));
  await tabs("Jobs", "[To review]");
  check("without clips To review says so", (await jobsText(page)).trim() === "Nothing to review");

  const fast = fireshare.answer(CHUNKS, { delayMs: 4000 });
  await approve(FIRST);
  await see("the running job in the status bar", statusItem(FIRST));
  check(`with its progress: ${await statusText(page)}`, / \d+%/.test(await statusText(page)));
  await page.screenshot("status bar running");
  fast();
  await tabs("Jobs", "[To review 1]");
  await see("the clip that awaits a review", reviewEntry(FIRST));
  check("the status bar doesn't count clips to review", !(await statusText(page)).includes("review"));

  const accept = fireshare.answer(CHUNKS, { status: 400, body: { error: "The disk is full." } });
  await approve(SECOND);
  await see("the failed job in the status bar", statusItem("1 failed"));
  check("a refusal leaves Fireshare connected", await shows(page, statusItem("Fireshare connected")));
  await page.click(railIcon("Jobs", true));
  await until("the panel to go", async () => (await panelSize(page, "Jobs")) === null);
  await page.screenshot("status bar failed");
  await page.click(statusItem("1 failed"));
  await tabs("[Jobs]", "To review 1");
  await see("the failed job", jobRow(SECOND, "The disk is full."));
  console.log("ok  a click on the failed job opens the hidden panel on Jobs");

  accept();
  await page.click(jobButton(SECOND, "Retry"));
  await tabs("[Jobs]", "To review 2");
  await gone("the failure to leave the status bar", statusItem("failed"));

  // Opening the tab reads the states: one clip failed meanwhile, the other's file is gone.
  const id = (title: string) => fireshare.uploads.find((u) => u.title === title)?.videoId ?? "";
  Object.assign(fireshare.clips.get(id(SECOND)) ?? {}, { scribe: "failed", transcript: null, reviewState: null });
  await page.click(tab("To review"));
  await see("the clip whose transcription failed", reviewInFireshare(SECOND));
  check("it doesn't count as waiting", (await jobsTabs(page))[1] === "[To review 1]");
  await page.screenshot("to review");
  await page.click(reviewEntry(FIRST));
  await see("the clip in the editor", transcript("knap"));
  await page.key(ESC);
  await gone("the editor to close", transcript("knap"));

  const clip = storedRecords().find((r) => r.title === FIRST)?.clip;
  if (!clip) throw new Error("the first highlight has no clip");
  rmSync(clip);
  await page.click(tab("Jobs"));
  await page.click(tab("To review"));
  await page.click(reviewEntry(FIRST));
  await see("a clip whose file is gone to open all the same", transcript("knap"));
  await until("its video from Fireshare", () => clipVideoShows(page), 30_000);
  await page.key(ESC);
  await gone("it to close", transcript("knap"));

  const down = fireshare.answer(STATES, { drop: true });
  await page.click(tab("Jobs"));
  await page.click(tab("To review"));
  await see("Fireshare not to be reachable", statusItem("Fireshare not reachable"));
  down();
  fireshare.tokenRevoked = true;
  await page.click(tab("Jobs"));
  await page.click(tab("To review"));
  await see("the token to be rejected", statusItem("Fireshare rejected the token"));
  await page.screenshot("token rejected");
  await page.click(statusItem("Fireshare rejected the token"));
  await see("the Fireshare settings", settingsSection("Fireshare"));
  console.log("ok  the status bar follows the last call, and a click opens the Fireshare settings");
}

export default { fireshare: { tags: [], games: [] }, steps } satisfies Part;
