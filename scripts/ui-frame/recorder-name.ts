// What a save tells Fireshare about the Recorder of a clip with Tracks: nothing until the name is
// changed, `null` once it is cleared, and after a reload the clip has what was chosen last.

import type { FireshareMock, Speaker, Transcript } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, check, until, DELETE } from "../ui-driver.ts";
import { clipBar, clipBarButton, clipTracks, menuItem, mergeSpeakerButton, openMenu, pickSpeakerPerson, reviewEntry, seer, stayingPerson, tab, transcript, transcriptWord } from "../ui-finders.ts";
import { clip } from "../ui-review.ts";

const [TRACKS, OTHER, MIX] = ["d1", "d2", "d3"];
const OTHERS = "From others";
const [ANA, BEN, CEM] = [1, 2, 3];
const PUT = "PUT /api/clips/*/correction";

const speaker = (label: string, person: { id: number; name: string } | null): Speaker => ({
  label,
  name: person?.name ?? null,
  person_id: person?.id ?? null,
  status: person ? "confirmed" : "anonymous",
  score: null,
  has_voice: true,
});
const line = (text: string, start: number, label: string) => text.split(" ").map((t, i) => ({ text: t, start: start + i * 0.4, end: start + i * 0.4 + 0.35, speaker: label, logprob: -0.1 }));
const said = (made_from: Transcript["made_from"], me: string): Transcript => ({
  language: "en",
  speakers: [speaker(me, made_from ? null : { id: ANA, name: "Ana" }), speaker("speaker_1", { id: BEN, name: "Ben" })],
  words: [...line("I am recording here", 0.5, me), ...line("hello there friend", 3, "speaker_1")],
  made_from,
});

const inOrder = (persons: Record<string, number | null>) => JSON.stringify(Object.fromEntries(Object.entries(persons).sort(([a], [b]) => (a < b ? -1 : 1))));

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  const names = async () => (await clipTracks(page)).map((t) => t.name).join(", ");
  const speakersAre = (wanted: string) => until(`the Speakers ${wanted}`, async () => (await names()).startsWith(`${wanted}, Add Speaker`));
  const saves = () => fireshare.requestsTo(PUT).map((r) => r.body as { extends: string | null; persons: Record<string, number | null> });
  /** Does `edit` and waits for the one save it leads to; what that says about Persons. */
  const saved = async (edit: () => Promise<unknown>) => {
    const before = saves().length;
    await edit();
    await until("the edit to be saved", () => saves().length > before);
    await see("Saved", clipBar("Saved"));
    return inOrder(saves()[saves().length - 1].persons);
  };
  const says = (what: string, persons: string, wanted: Record<string, number | null>) => check(`${what}: ${persons}`, persons === inOrder(wanted));
  const remove = (word: string) => async () => {
    await page.click(transcriptWord(word));
    await page.key(DELETE);
  };
  const open = async (title: string) => {
    await page.click(reviewEntry(title, OTHERS));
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
  says("merging into the Recorder says who was picked", await saved(() => page.click(stayingPerson("Ben"))), { mic: BEN });
  await openAgain("Linked");
  await speakersAre("Ben");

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
      [OTHER]: clip("Other", "tim", 3, { transcript: said("tracks", "mic") }),
      [MIX]: clip("Mix", "tim", 4, { transcript: said(null, "speaker_0") }),
    },
  },
  steps,
} satisfies Part;
