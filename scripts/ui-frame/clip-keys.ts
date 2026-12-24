// Correcting a word by keys right after the clip was opened with the mouse, in each way there is: the
// keys must reach the editor, although something else was clicked last. A button reached with Tab keeps Enter.

import type { FireshareMock } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, RECORDING_ID, check, until, ENTER, ESC, TAB } from "../ui-driver.ts";
import {
  clipBar,
  clipBarButton,
  clipWords,
  dialogButton,
  focusedTitle,
  goner,
  highlightRow,
  openReviewEntry,
  recording,
  recordingIsReady,
  reviewChip,
  reviewEntry,
  seer,
  selectedHighlightRow,
  tab,
  transcript,
  transcriptTime,
  wordField,
  wordFieldText,
} from "../ui-finders.ts";

const [FIRST, SECOND] = ["First seeded moment", "Second seeded moment"];

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  const gone = goner(page);
  const clip = (title: string) => {
    const found = fireshare.clips.get(fireshare.uploads.find((u) => u.title === title)?.videoId ?? "");
    if (!found) throw new Error(`"${title}" is not on the mock`);
    return found;
  };
  const approve = async (title: string) => {
    await page.click(highlightRow(title));
    await until(`"${title}" to be selected`, async () => (await selectedHighlightRow(page))?.title.includes(title));
    await page.key("a");
    await until("the picker", () => focusedTitle(page));
    await page.key(ENTER);
    await page.key(ENTER);
    await see(`"${title}" to await its review`, highlightRow(title, "Awaiting review"));
  };
  const opened = async (title: string) => {
    await see("the clip", clipBar(title));
    await see("its transcript", transcript("knap"));
  };
  /** J, Enter and a word typed into the open clip `title`; the field stays open. */
  const correct = async (title: string, how: string) => {
    await page.key("j");
    await until("J to select the unsure word", async () => (await clipWords(page)).some((w) => w.selected && w.text === "knap"));
    await page.key(ENTER);
    const field = await until("the word's field", () => wordField(page), 3_000).catch(() => false);
    for (const letter of "robot") await page.key(letter);
    await page.screenshot(`typed ${how}`);
    // Marking reviewed is a request; give a wrong one the time to arrive.
    if (!field) await until("a wrong review mark", () => clip(title).reviewState === "reviewed", 1_000).catch(() => {});
    check(`typing a correction ${how} doesn't mark the clip reviewed`, clip(title).reviewState === "awaiting_review");
    check(`Enter opens the selected word ${how}, and the letters land in it`, (await wordFieldText(page)) === "robot");
  };
  /** Esc drops the word and then the selection. */
  const dropWord = async () => {
    await page.key(ESC);
    await until("the field to close", async () => !(await wordField(page)));
    await page.key(ESC);
    await until("nothing to be selected", async () => !(await clipWords(page)).some((w) => w.selected));
  };

  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  await page.click(tab("Highlights"));
  await approve(FIRST);
  await approve(SECOND);

  await page.click(tab("To review"));
  await page.click(reviewEntry(FIRST));
  await opened(FIRST);
  await correct(FIRST, "after a click on its row in To review");
  await dropWord();

  await page.click(openReviewEntry(FIRST));
  await correct(FIRST, "after a click on the row of the open clip");
  await dropWord();

  await page.click(transcriptTime("0:00"));
  await correct(FIRST, "after a click on a button of the editor");

  const refuse = fireshare.answer("PUT /api/clips/*/correction", { status: 400, body: { error: "Not today." } });
  await page.key(ENTER);
  await page.click(reviewEntry(SECOND));
  await page.click(dialogButton("Discard"));
  refuse();
  await opened(SECOND);
  await correct(SECOND, "after the question about an unsaved edit");
  await dropWord();
  await page.key(ESC);
  await gone("the clip", clipBar(SECOND));

  await page.click(reviewChip(SECOND));
  await opened(SECOND);
  await correct(SECOND, "after opening it from its badge");
  await page.key(ESC);
  await until("the field to close", async () => !(await wordField(page)));

  // From the editor itself, Tab goes to the first button of the clip bar: the way back.
  await page.click(openReviewEntry(SECOND));
  check("one word is selected", (await clipWords(page)).filter((w) => w.selected).length === 1);
  await page.key(TAB);
  await page.screenshot("tabbed to the way back");
  await page.key(ENTER);
  await gone("the clip", clipBar(SECOND));
  console.log("ok  Enter presses a button reached with Tab, also with one word selected");

  await page.click(reviewChip(SECOND));
  await opened(SECOND);
  await page.key("r");
  await page.click(clipBarButton("Next clip"));
  await opened(FIRST);
  await correct(FIRST, "after Next clip");
  await page.key(ENTER);
  await until("the correction to be saved", () => JSON.stringify(clip(FIRST).transcript).includes('"robot"') || JSON.stringify(clip(FIRST).correction).includes('"robot"'));
  check("the corrected clip still awaits its review", clip(FIRST).reviewState === "awaiting_review");
}

export default { fireshare: { tags: [], games: [] }, steps } satisfies Part;
