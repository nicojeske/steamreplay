// What a save tells Fireshare about the Recorder of a clip with Tracks: nothing until the name is
// changed, `null` once it is cleared, and after a reload the clip has what was chosen last.

import type { FireshareMock, Transcript } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, check, until } from "../ui-driver.ts";
import { clipBarButton, clipTracks, menuItem, mergeSpeakerButton, openMenu, openReviewEntry, pickSpeakerPerson, reviewEntry, seer, stayingPerson, tab, transcript } from "../ui-finders.ts";
import { PUT_CORRECTION, PUT_SPEAKER, clip, correctionSaves, line, removeWord, savedAfter, speaker } from "../ui-review.ts";

const [TRACKS, OTHER, MIX] = ["d1", "d2", "d3"];
const OTHERS = "From others";
const [ANA, BEN, CEM] = [1, 2, 3];
const said = (made_from: Transcript["made_from"], me: string): Transcript => ({
  language: "en",
  speakers: [speaker(me, made_from ? null : { id: ANA, name: "Ana" }), speaker("speaker_1", { id: BEN, name: "Ben" })],
  words: [...line("I am recording here", 0.5, me), ...line("hello there friend", 3, "speaker_1")],
  made_from,
});

/** The Recorder is in it with no word. */
const quiet: Transcript = { language: "en", speakers: [speaker("mic", null), speaker("speaker_1", { id: BEN, name: "Ben" })], words: line("hello there friend", 3, "speaker_1"), made_from: "tracks" };

const inOrder = (persons: Record<string, number | null>) => JSON.stringify(Object.fromEntries(Object.entries(persons).sort(([a], [b]) => (a < b ? -1 : 1))));

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  const names = async () => (await clipTracks(page)).map((t) => t.name).join(", ");
  const speakersAre = (wanted: string) => until(`the Speakers ${wanted}`, async () => (await names()).startsWith(`${wanted}, Add Speaker`));
  /** Does `edit` and waits for the one save it leads to; what that says about Persons. */
  const saved = async (edit: () => Promise<unknown>) => inOrder((await savedAfter(page, fireshare, edit)).persons);
  const says = (what: string, persons: string, wanted: Record<string, number | null>) => check(`${what}: ${persons}`, persons === inOrder(wanted));
  const remove = (word: string) => () => removeWord(page, word);
  const open = async (title: string) => {
    await page.click(reviewEntry(title, OTHERS));
    // The clip before stays until Fireshare said who has this one open, and it looks the same.
    await see(`${title} to be the open clip`, openReviewEntry(title, OTHERS));
    await see(`the transcript of ${title}`, transcript("hello"));
  };
  /** Opens another clip and this one again, which loads it from Fireshare. */
  const openAgain = async (title: string) => {
    await open("Other");
    await speakersAre("Recorder, Ben");
    await open(title);
  };

  await page.click(tab("To review"));
  await open("Tracks");
  await speakersAre("Ana, Ben");

  says("the first save leaves out the names nobody touched", await saved(remove("am")), {});
  says("a later one that changes words leaves out only the Recorder", await saved(remove("recording")), { speaker_1: BEN });

  says("clearing the Recorder's name is stated", await saved(() => pickSpeakerPerson(page, "Ana", null)), { speaker_1: BEN, mic: null });
  await speakersAre("Recorder, Ben");
  await page.screenshot("cleared");
  says("and not again with the next word", await saved(remove("there")), { speaker_1: BEN });
  await openAgain("Tracks");
  await speakersAre("Recorder, Ben");
  console.log("ok  after a reload the name is still gone");

  says("a name is stated once", await saved(() => pickSpeakerPerson(page, "Recorder", CEM)), { speaker_1: BEN, mic: CEM });
  says("clearing it after that", await saved(() => pickSpeakerPerson(page, "Cem", null)), { speaker_1: BEN, mic: null });
  says("undoing that after the save brings it back", await saved(() => page.click(clipBarButton("Undo"))), { speaker_1: BEN, mic: CEM });
  says("redoing clears it again", await saved(() => page.click(clipBarButton("Redo"))), { speaker_1: BEN, mic: null });
  says("and undoing once more", await saved(() => page.click(clipBarButton("Undo"))), { speaker_1: BEN, mic: CEM });
  const undone = await saved(async () => {
    await pickSpeakerPerson(page, "Cem", null);
    await page.click(clipBarButton("Undo"));
  });
  says("undone before the save, the Recorder isn't mentioned", undone, { speaker_1: BEN });
  await openAgain("Tracks");
  await speakersAre("Cem, Ben");

  // The uploading account is linked to another Person while the clip is open.
  await open("Linked");
  await speakersAre("Ana, Ben");
  await saved(remove("am"));
  fireshare.clips.get("d4")!.recorder = CEM;
  says("a word saved after Fireshare took somebody else for the Recorder", await saved(remove("recording")), { speaker_1: BEN });
  await openAgain("Linked");
  await speakersAre("Cem, Ben");
  console.log("ok  leaves that Person on the clip");

  await page.click(mergeSpeakerButton("Ben"));
  await see("the merge menu", openMenu("Merge Ben into"));
  await page.click(menuItem("Cem"));
  await see("the question who stays", openMenu("Which Person stays?"));
  says("merging into the Recorder keeping theirs leaves them out", await saved(() => page.click(stayingPerson("Cem"))), {});
  says("undone, the other Speaker is back", await saved(() => page.click(clipBarButton("Undo"))), { speaker_1: BEN });
  await page.click(mergeSpeakerButton("Ben"));
  await page.click(menuItem("Cem"));
  says("merging into the Recorder says who was picked", await saved(() => page.click(stayingPerson("Ben"))), { mic: BEN });
  await openAgain("Linked");
  await speakersAre("Ben");

  // The clearing is not stored yet when the Recorder's words go: the save that takes them away says it.
  await open("Silenced");
  await speakersAre("Ana, Ben");
  const nameStored = fireshare.answer(PUT_SPEAKER, { status: 500, body: { error: "Busy." } });
  await pickSpeakerPerson(page, "Ana", null);
  await until("the name to be tried", () => fireshare.requestsTo(PUT_SPEAKER).length > 0);
  const wordsStored = fireshare.answer(PUT_CORRECTION, { status: 500, body: { error: "Busy." } });
  for (const word of ["I", "am", "recording", "here"]) await removeWord(page, word);
  wordsStored();
  await until("the words to be stored", () => fireshare.clips.get("d5")!.correction?.transcript.words.length === 3, 70_000);
  nameStored();
  const silenced = correctionSaves(fireshare).at(-1)!;
  check("the stored save has no word of the Recorder", silenced.words.every((w) => w.speaker !== "mic"));
  says("and states the clearing", inOrder(silenced.persons), { mic: null });
  await openAgain("Silenced");
  await speakersAre("Recorder, Ben");

  // A Recorder without words whom nobody named stays out of a save.
  await open("Quiet");
  await speakersAre("Recorder, Ben");
  says("a Recorder without words and without a name is left out", await saved(remove("friend")), {});

  // On a Transcript from the Mix every name goes along, and a cleared one is left out.
  await open("Mix");
  await speakersAre("Ana, Ben");
  await saved(remove("am"));
  says("from the Mix, a save has every name", await saved(remove("recording")), { speaker_0: ANA, speaker_1: BEN });
  says("without the one cleared", await saved(() => pickSpeakerPerson(page, "Ana", null)), { speaker_1: BEN });
}

export default {
  fireshare: {
    persons: [{ id: ANA, name: "Ana" }, { id: BEN, name: "Ben" }, { id: CEM, name: "Cem" }],
    clips: {
      [TRACKS]: clip("Tracks", "tim", 1, { transcript: said("tracks", "mic"), recorder: ANA }),
      d4: clip("Linked", "tim", 2, { transcript: said("tracks", "mic"), recorder: ANA }),
      d5: clip("Silenced", "tim", 5, { transcript: said("tracks", "mic"), recorder: ANA }),
      d6: clip("Quiet", "tim", 6, { transcript: quiet, recorder: null }),
      [OTHER]: clip("Other", "tim", 3, { transcript: said("tracks", "mic") }),
      [MIX]: clip("Mix", "tim", 4, { transcript: said(null, "speaker_0") }),
    },
  },
  steps,
} satisfies Part;
