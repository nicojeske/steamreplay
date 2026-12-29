// A clip that Fireshare transcribes again while it is open: the first save is refused, the new
// transcript is loaded and a notice says so, and no word of the old one replaces it.

import { type FireshareMock, sampleTranscript } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, RECORDING_ID, check, until, DELETE } from "../ui-driver.ts";
import {
  clipBar,
  clipBarButton,
  clipBarButtonDisabled,
  clipNotice,
  dialogButton,
  dismissNotice,
  menuItem,
  recording,
  recordingIsReady,
  reviewChip,
  seer,
  shows,
  speakerSuggestion,
  tab,
  transcript,
  transcriptWord,
} from "../ui-finders.ts";
import { approve } from "../ui-review.ts";

const TITLE = "First seeded moment";
const PUT = "PUT /api/clips/*/correction";
const NAME = "PUT /api/clips/*/speakers/*";
type Save = { extends: string | null; transcription?: string | null };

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
}

export default { fireshare: { tags: [], games: [] }, steps } satisfies Part;
