// Correcting a word by keys right after a click on the clip in To review: the keys must reach the
// editor, although the row was clicked last.

import type { FireshareMock } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, RECORDING_ID, check, until, ENTER } from "../ui-driver.ts";
import { clipBar, clipWords, focusedTitle, highlightRow, recording, recordingIsReady, reviewEntry, seer, selectedHighlightRow, tab, transcript, wordField } from "../ui-finders.ts";

const TITLE = "First seeded moment";

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  await page.click(tab("Highlights"));
  await page.click(highlightRow(TITLE));
  await until("the suggestion to be selected", async () => (await selectedHighlightRow(page))?.title.includes(TITLE));
  await page.key("a");
  await until("the picker", () => focusedTitle(page));
  await page.key(ENTER);
  await page.key(ENTER);
  await see("the clip to await its review", highlightRow(TITLE, "Awaiting review"));

  await page.click(tab("To review"));
  await page.click(reviewEntry(TITLE));
  await see("the clip", clipBar(TITLE));
  await see("its transcript", transcript("knap"));
  await page.key("j");
  await until("J to select the unsure word", async () => (await clipWords(page)).some((w) => w.selected && w.text === "knap"));
  await page.key(ENTER);
  const opened = await until("the word's field", () => wordField(page), 3_000).catch(() => false);
  for (const letter of "robot") await page.key(letter);
  await page.screenshot("typed");
  const [clip] = fireshare.clips.values();
  // Marking reviewed is a request; give a wrong one the time to arrive.
  await until("a wrong review mark", () => clip.reviewState === "reviewed", 1_000).catch(() => {});
  check("typing a correction doesn't mark the clip reviewed", clip.reviewState === "awaiting_review");
  check("Enter opens the selected word right after the clip was clicked in To review", opened);
}

export default { fireshare: { tags: [], games: [] }, steps } satisfies Part;
