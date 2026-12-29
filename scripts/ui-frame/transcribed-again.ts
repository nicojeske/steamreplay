// A clip that Fireshare transcribes again while it is open: the first save is refused, the new
// transcript is loaded and a notice says so, and no word of the old one replaces it.

import { type FireshareMock, type Speaker, type Transcript, sampleTranscript } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, RECORDING_ID, check, until, DELETE } from "../ui-driver.ts";
import {
  clipBar,
  clipBarButton,
  clipBarButtonDisabled,
  clipNotice,
  clipTracks,
  dialogButton,
  dismissNotice,
  menuItem,
  pickSpeakerPerson,
  recording,
  recordingIsReady,
  reviewChip,
  reviewEntry,
  seer,
  shows,
  speakerSuggestion,
  tab,
  transcript,
  transcriptWord,
} from "../ui-finders.ts";
import { approve, clip as clipOf } from "../ui-review.ts";

const TITLE = "First seeded moment";
const PUT = "PUT /api/clips/*/correction";
const NAME = "PUT /api/clips/*/speakers/*";
type Save = { extends: string | null; transcription?: string | null; persons: Record<string, number | null> };
const [ANA, BEN] = [1, 2];

/** "I am <word> here" by Speaker `label`: the Recorder on one from the Tracks, else Ana. */
const said = (word: string, label: string, made_from: Transcript["made_from"]): Transcript => {
  const ana: Speaker = { label, name: "Ana", person_id: ANA, status: "confirmed", score: null, has_voice: true };
  const words = ["I", "am", word, "here"].map((text, i) => ({ text, start: 0.5 + i * 0.4, end: 0.85 + i * 0.4, speaker: label, logprob: -0.1 }));
  return { language: "en", speakers: [ana], words, made_from };
};

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  await page.click(tab("Highlights"));
  await approve(page, TITLE);

  const clip = () => fireshare.clips.get(fireshare.uploads.find((u) => u.title === TITLE)!.videoId)!;
  /** Fireshare hears `word` in place of "knap" this time. */
  const transcribeAgain = (word: string) => {
    const again = sampleTranscript();
    again.words[2].text = word;
    clip().transcript = again;
  };
  const open = async (word: string) => {
    await page.click(reviewChip(TITLE));
    await see("the clip", clipBar(TITLE));
    await see(`its transcript with "${word}"`, transcript(word));
  };
  const remove = async (word: string) => {
    await page.click(transcriptWord(word));
    await page.key(DELETE);
  };
  const saves = () => fireshare.requestsTo(PUT).map((r) => r.body as Save);
  const words = () => clip().correction?.transcript.words.map((w) => w.text).join(" ");
  const stored = (what: string, revision: number) => until(what, () => clip().correction?.meta.revision === revision);
  const noNotice = async (when: string) => check(`no save is refused ${when}`, !(await shows(page, clipNotice(""))));

  await open("knap");
  transcribeAgain("knapp");
  await remove("Ja");
  await see("the notice says that the clip was transcribed again", clipNotice("This clip was transcribed again since you loaded it."));
  await see("and that the edit was not saved", clipNotice("The editor loaded the new transcript; your last edit was not saved."));
  await see("the new transcript is loaded", transcript("knapp"));
  await until("nothing of the old session is left to undo", () => shows(page, clipBarButtonDisabled("Undo")));
  await page.screenshot("transcribed again");
  // Longer than the autosave waits.
  await new Promise((r) => setTimeout(r, 3_000));
  check("the old words were sent once and not stored", saves().length === 1 && clip().correction === null);

  // A name alone starts no Correction, and the next word starts one from the new transcript.
  await page.click(dismissNotice);
  await page.click(speakerSuggestion("Speaker 2", "Ben? 79%"));
  await until("the name to be stored by itself", () => fireshare.requestsTo(NAME).length === 1 && clip().correction === null);
  await remove("Ja");
  await stored("the next edit to be saved", 1);
  check(`it has the new words: ${words()}`, words() === "Das war knapp Mann");
  await remove("Mann");
  await stored("the edit after it to be saved", 2);
  const [refused, first, second] = saves();
  check("both starts named what was loaded, each another one", !!refused.transcription && !!first.transcription && refused.transcription !== first.transcription);
  check("a save that extends the Correction names none", second.extends !== null && !("transcription" in second));
  await noNotice("after that");

  // Transcribed again beside the Correction: after the revert, the next start is from that one.
  transcribeAgain("knappe");
  await page.click(clipBarButton("More for this clip"));
  await page.click(menuItem("Revert to Scribe", true));
  await page.click(dialogButton("Revert"));
  await see("the third transcript", transcript("knappe"));
  await remove("Ja");
  await stored("the first edit after the revert to be saved", 1);
  check(`it is from the third transcript: ${words()}`, words() === "Das war knappe Mann" && saves().at(-1)!.transcription !== first.transcription);
  await noNotice("after a revert");

  // A Fireshare before 1.22 names no transcription, and is told none.
  await page.click(clipBarButton("Recording"));
  await until("the recording again", () => recordingIsReady(page));
  fireshare.namesTranscriptions = false;
  clip().correction = null;
  await open("knappe");
  const before = saves().length;
  await remove("Ja");
  await until("the save to the older Fireshare", () => saves().length === before + 1 && clip().correction !== null);
  check("it names no transcription", saves().at(-1)!.extends === null && !("transcription" in saves().at(-1)!));
  await noNotice("by an older Fireshare");
  fireshare.namesTranscriptions = true;

  // From the Mix first, then from the Tracks, then from them again with another Recorder: what a save
  // says of the Recorder goes by the clip as loaded last.
  const theirs = fireshare.clips.get("e1")!;
  const speakerIs = (name: string) => until(`the Speaker ${name}`, async () => (await clipTracks(page))[0]?.name === name);
  const refusedAfter = async (again: Transcript, recorder: number, word: string) => {
    Object.assign(theirs, { transcript: again, recorder });
    await remove("am");
    await see("the refusal", clipNotice("This clip was transcribed again since you loaded it."));
    await see(`the transcript with "${word}"`, transcript(word));
    await page.click(dismissNotice);
  };
  /** Does `edit`; what the save it leads to says about Persons. */
  const persons = async (edit: () => Promise<unknown>) => {
    const count = saves().length;
    await edit();
    await until("the edit to be saved", () => saves().length > count);
    await see("Saved", clipBar("Saved"));
    return JSON.stringify(saves().at(-1)!.persons);
  };
  await page.click(tab("To review"));
  await page.click(reviewEntry("Theirs", "From others"));
  await see("the transcript from the Mix", transcript("mixed"));
  await refusedAfter(said("tracked", "mic", "tracks"), ANA, "tracked");
  await speakerIs("Ana");
  await refusedAfter(said("retracked", "mic", "tracks"), BEN, "retracked");
  await speakerIs("Ben");
  const start = await persons(() => remove("am"));
  const word = await persons(() => remove("here"));
  check(`saves that change words leave the Recorder out: ${start} ${word}`, start === "{}" && word === "{}");
  const named = await persons(() => pickSpeakerPerson(page, "Ben", ANA));
  check(`naming who it was before the last transcription is stated: ${named}`, named === JSON.stringify({ mic: ANA }));
  const cleared = await persons(() => pickSpeakerPerson(page, "Ana", null));
  check(`and so is clearing it: ${cleared}`, cleared === JSON.stringify({ mic: null }));
  await noNotice("with the new Recorder");
}

export default {
  fireshare: { tags: [], games: [], clips: { e1: clipOf("Theirs", "tim", 1, { transcript: said("mixed", "speaker_0", null) }) } },
  steps,
} satisfies Part;
