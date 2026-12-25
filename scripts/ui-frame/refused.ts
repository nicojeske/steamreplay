// A save that Fireshare refuses as outdated: somebody else changed the clip since it was loaded.
// Their version is loaded, a notice names them, and nothing of theirs is overwritten.

import type { FireshareMock, Word } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, RECORDING_ID, check, until, DELETE, ENTER } from "../ui-driver.ts";
import {
  button,
  clipBar,
  clipBarButton,
  clipNotice,
  dialogButton,
  dismissNotice,
  focusedTitle,
  highlightRow,
  menuItem,
  recording,
  recordingIsReady,
  reviewChip,
  selectedHighlightRow,
  shows,
  speakerSuggestion,
  tab,
  transcript,
  transcriptWord,
  seer,
} from "../ui-finders.ts";

const [FIRST, SECOND] = ["First seeded moment", "Second seeded moment"];
const PUT = "PUT /api/clips/*/correction";
const NAME = "PUT /api/clips/*/speakers/*";

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  const approve = async (title: string) => {
    await page.click(highlightRow(title));
    await until(`"${title}" to be selected`, async () => (await selectedHighlightRow(page))?.title.includes(title));
    await page.key("a");
    await until("the picker", () => focusedTitle(page));
    await page.key(ENTER);
    await page.key(ENTER);
    await see(`"${title}" to await its review`, highlightRow(title, "Awaiting review"));
  };

  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  await page.click(tab("Highlights"));
  await approve(FIRST);
  await approve(SECOND);

  const idOf = (title: string) => fireshare.uploads.find((u) => u.title === title)!.videoId;
  const clip = (title: string) => fireshare.clips.get(idOf(title))!;
  const words = (title: string) => (clip(title).correction?.transcript.words ?? []).map((w) => w.text).join(" ");
  const revision = (title: string) => clip(title).correction?.meta.revision ?? null;
  const open = async (title: string) => {
    await page.click(reviewChip(title));
    await see("the clip", clipBar(title));
    await see("its transcript", transcript("Mann"));
  };
  /** Somebody else turns one word of the clip into another. */
  const tim = (title: string, from: string, to: string) => fireshare.saveAs(idOf(title), "Tim", (all: Word[]) => all.map((w) => (w.text === from ? { ...w, text: to } : w)));
  const remove = async (word: string) => {
    await page.click(transcriptWord(word));
    await page.key(DELETE);
  };
  const stored = (title: string, what: string, at: number) => until(what, () => revision(title) === at);
  const noNotice = async (when: string) => check(`no save is refused ${when}`, !(await shows(page, clipNotice(""))));

  // Two people start on a clip without a Correction: the second gets the notice.
  await open(FIRST);
  tim(FIRST, "Das", "Dies");
  await remove("Ja");
  await see("the notice names who saved", clipNotice("Tim changed this clip"));
  await see("and says the edit was not saved", clipNotice("The editor loaded that version; your last edit was not saved."));
  await see("their version is loaded", transcript("Dies"));
  check("their work is as they saved it", revision(FIRST) === 1 && words(FIRST) === "Dies war knap Ja Mann");
  await until("nothing of the old session is left to undo", () => shows(page, `${clipBarButton("Undo")}[@disabled]`));
  await page.screenshot("refused");

  // Editing goes on from their version, and one person's edits and undos are never refused.
  await page.click(dismissNotice);
  await remove("Ja");
  await stored(FIRST, "the next edit to be saved", 2);
  await page.click(clipBarButton("Undo"));
  await stored(FIRST, "the undo to be saved", 3);
  await page.click(clipBarButton("Redo"));
  await stored(FIRST, "the redo to be saved", 4);
  check("it has the edit", words(FIRST) === "Dies war knap Mann");
  await noNotice("after one's own edits, undo and redo");

  // Mark reviewed with an edit that is then refused.
  tim(FIRST, "war", "ist");
  await remove("knap");
  await page.key("r");
  await see("R with a refused edit says who saved", clipNotice("Tim changed this clip"));
  await see("and that nothing was marked", clipNotice("The Review state was not changed."));
  await see("their version is loaded before anything is marked", transcript("ist"));
  check("the clip still awaits its review", clip(FIRST).reviewState === "awaiting_review" && fireshare.requestsTo("PUT /api/clips/*/reviewed").length === 0);
  await page.screenshot("refused mark");

  // Closing the window during a refusal keeps it open, so that the notice is seen.
  tim(FIRST, "ist", "wird");
  await remove("knap");
  await page.click(button("Close the window"));
  await see("the refused save of a closing window", clipNotice("Tim changed this clip"));
  await see("their version again", transcript("wird"));
  check("the window stays open with the clip, without a question", (await shows(page, clipBar(FIRST))) && !(await shows(page, dialogButton("Discard"))));

  // Revert to Scribe on a clip somebody else changed meanwhile deletes nothing.
  const before = revision(FIRST);
  tim(FIRST, "wird", "bleibt");
  await page.click(clipBarButton("More for this clip"));
  await page.click(menuItem("Revert to Scribe", true));
  await page.click(dialogButton("Revert"));
  await see("the refused revert", clipNotice("The editor loaded that version; nothing was reverted."));
  await see("their version after it", transcript("bleibt"));
  check("their correction is still there", revision(FIRST) === before! + 1);
  await page.screenshot("refused revert");

  // Names and words right after each other, while somebody else names a Speaker.
  await page.click(clipBarButton("Recording"));
  await until("the recording again", () => recordingIsReady(page));
  await open(SECOND);
  Object.assign(clip(SECOND).transcript!.speakers[0], { person_id: 2, name: "Ben" });
  await page.click(speakerSuggestion("Speaker 2", "Ben? 79%"));
  await remove("Mann");
  await stored(SECOND, "the word to be saved after the name", 1);
  await noNotice("with a name and a word right after each other");
  check("the name went first, by itself", fireshare.requestsTo(NAME).length === 1);
  const start = fireshare.requestsTo(PUT).at(-1)!.body as { extends: null; revision: null; persons: Record<string, number> };
  check(`the start states no Correction and no untouched name: ${JSON.stringify(start.persons)}`, start.extends === null && start.revision === null && Object.keys(start.persons).length === 0);
  const persons = () => clip(SECOND).correction!.transcript.speakers.map((s) => s.person_id).join();
  check(`Fireshare keeps both names: ${persons()}`, persons() === "2,2");
  await remove("Ja");
  await stored(SECOND, "the next word to be saved", 2);
  check(`the name given meanwhile is in every later save: ${persons()}`, persons() === "2,2");
  await noNotice("after it");
  await page.click(clipBarButton("Undo"));
  await page.click(clipBarButton("Undo"));
  await stored(SECOND, "both undos to be saved", 3);
  check(`an undo does not take the kept name away: ${persons()}`, persons() === "2,2");
  await noNotice("after undoing");

  // A Fireshare before 1.19 keeps no revisions, and is told none.
  await page.click(clipBarButton("Recording"));
  await until("the recording again", () => recordingIsReady(page));
  fireshare.tokenQueue = false;
  await open(SECOND);
  const sent = fireshare.requestsTo(PUT).length;
  await remove("Ja");
  await until("the save to the older Fireshare", () => fireshare.requestsTo(PUT).length === sent + 1);
  await until("it to be stored", () => shows(page, clipBar("Saved")));
  check("it states no revision", !("revision" in (fireshare.requestsTo(PUT).at(-1)!.body as object)));
  await noNotice("by an older Fireshare");
}

export default { fireshare: { tags: [], games: [] }, steps } satisfies Part;
