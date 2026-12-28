// The clip editor opens while the recording plays, and closes again: the recording stands where it was, and
// nothing plays by itself. Only a Refresh that changes its footage lets it go on (`refresh-playing`).

import type { Part } from "../ui-check-frame.ts";
import { type Page, RECORDING_ID, check, sleep, until, ENTER } from "../ui-driver.ts";
import {
  clipBarButton,
  focusedTitle,
  highlightRow,
  playheadSeconds,
  recording,
  recordingIsReady,
  reviewChip,
  selectedHighlightRow,
  shows,
  tab,
  videoStandsStill,
  seer,
} from "../ui-finders.ts";

const FIRST = "First seeded moment";

async function steps(page: Page) {
  const see = seer(page);
  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  await page.click(tab("Highlights"));
  await page.click(highlightRow(FIRST));
  await until(`"${FIRST}" to be selected`, async () => (await selectedHighlightRow(page))?.title.includes(FIRST));
  await page.key("a");
  await until("the picker", () => focusedTitle(page));
  await page.key(ENTER);
  await page.key(ENTER);
  await see("it to await its review", highlightRow(FIRST, "Awaiting review"));

  await page.key("k");
  await until("the video to stop", () => videoStandsStill(page));
  await page.key(" ");
  await until("it to play", async () => !(await videoStandsStill(page)));
  await sleep(1000);
  await page.click(reviewChip(FIRST));
  await until("the clip editor", () => shows(page, clipBarButton("Recording")));
  await page.screenshot("in the clip editor");
  await page.click(clipBarButton("Recording"));
  await until("the recording again", () => recordingIsReady(page));
  await sleep(3000);
  const at = await playheadSeconds(page);
  await page.screenshot("back from the clip editor");
  check(`back from the clip editor, nothing plays (at ${at} s)`, await videoStandsStill(page));
}

export default { fireshare: { tags: [], games: [] }, steps } satisfies Part;
