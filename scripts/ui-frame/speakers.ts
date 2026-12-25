// The clip editor's tracks: what the Speakers' headers can do, a word dropped on Add Speaker, the
// words zoomed out and in, the strip of the whole clip, and clips without a transcript or a length.

import { rmSync } from "node:fs";
import type { FireshareMock } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { close } from "../ui-cutting.ts";
import { type Page, RECORDING_ID, check, sleep, storedRecords, until, CTRL, ENTER, ESC, combo } from "../ui-driver.ts";
import {
  acceptAllButton,
  addSpeakerButton,
  addSpeakerHint,
  clipPlayhead,
  clipPlayer,
  clipTracks,
  clipTracksScroll,
  clipTurnTexts,
  clipWords,
  focusedTitle,
  highlightRow,
  menuItem,
  mergeSpeakerButton,
  openMenu,
  recording,
  recordingIsReady,
  reviewChip,
  rulerTimes,
  selectedHighlightRow,
  shows,
  speakerSuggestion,
  tab,
  trackPoint,
  transcript,
  seer,
} from "../ui-finders.ts";

const [FIRST, SECOND] = ["First seeded moment", "Second seeded moment"];
/** Longer than the clip's file: zoomed out, a word has no room for its text. */
const LENGTH_S = 40;
/** Without a length from Fireshare or a transcript, the tracks reach to here: past the video. */
const LAUGHTER_END_S = 16;

const word = (text: string, start: number, speaker: number, unsure = false) => ({ text, start, end: start + 0.4, speaker: `speaker_${speaker}`, logprob: unsure ? -2 : -0.1, ...(unsure && { unsure }) });
const sentence = (words: string, start: number, speaker: number) => words.split(" ").map((text, i) => word(text, start + i * 0.45, speaker));
const TRANSCRIPT = {
  language: "en",
  speakers: [
    { label: "speaker_0", name: "Ana", person_id: 1, status: "confirmed" as const, score: null, has_voice: true },
    { label: "speaker_1", name: "Ben", person_id: 2, status: "suggested" as const, score: 0.71, has_voice: true },
    { label: "speaker_2", name: null, person_id: null, status: "anonymous" as const, score: null, has_voice: true },
  ],
  words: [...sentence("who let the chicken into this arena", 1, 0), word("maybe", 6, 0, true), ...sentence("it was already here", 10, 1), ...sentence("the chicken wins", 20, 2)],
};

type Point = { x: number; y: number };

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  const pointer = (...actions: object[]) => page.perform({ type: "pointer", id: "mouse", actions });
  const [down, up] = [{ type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }];
  const to = ({ x, y }: Point) => ({ type: "pointerMove", x, y, duration: 100 });
  const click = (at: Point) => pointer(to(at), down, up);
  const names = async () => (await clipTracks(page)).map((t) => t.name).join(", ");
  const tracksAre = (wanted: string) => until(`the tracks ${wanted}`, async () => (await names()) === wanted);
  const theWord = async (text: string) => {
    const found = (await clipWords(page)).find((w) => w.text === text);
    if (!found) throw new Error(`no word "${text}"`);
    return found;
  };

  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  await page.click(tab("Highlights"));
  for (const title of [FIRST, SECOND]) {
    await page.click(highlightRow(title));
    await until(`"${title}" to be selected`, async () => (await selectedHighlightRow(page))?.title.includes(title));
    await page.key("a");
    await until("the picker", () => focusedTitle(page));
    await page.key(ENTER);
    await page.key(ENTER);
    await see(`"${title}" to await its review`, highlightRow(title, "Awaiting review"));
  }

  await page.click(reviewChip(FIRST));
  await see("the transcript", transcript("chicken"));
  await tracksAre("Ana, Speaker 2, Speaker 3, Add Speaker, Audio, Laughter");
  check("a Speaker's track is 58 px high", (await clipTracks(page)).slice(0, 3).every((t) => t.height === 58));
  check("the panel is as high as its tracks", !(await clipTracksScroll(page)));

  check(`zoomed out, turns show their text: ${(await clipTurnTexts(page)).join(" / ")}`, (await clipTurnTexts(page))[0].startsWith("who let the chicken into"));
  check("and their words none", (await clipWords(page)).every((w) => !w.showsText));
  await click(await theWord("arena"));
  await until("the word to be selected on the thin strip", async () => (await theWord("arena")).selected);
  check("the playhead is at the word", close((await clipPlayhead(page)) ?? -1, 3.7, 0.11));
  await page.screenshot("zoomed out");

  const add = await trackPoint(page, "Add Speaker", 5, LENGTH_S);
  const from = await theWord("arena");
  await pointer(to(from), down, to({ x: from.x + 10, y: from.y }));
  check(`while dragging, the row says: ${await addSpeakerHint(page)}`, (await addSpeakerHint(page)) === "Drop here for a new Speaker");
  await pointer(to(add));
  check("over it, the hint makes room for the word", (await addSpeakerHint(page)) === "");
  await page.screenshot("onto Add Speaker");
  await pointer(up);
  await tracksAre("Ana, Speaker 2, Speaker 3, Speaker 4, Add Speaker, Audio, Laughter");
  check("the dropped word has a new Speaker", (await theWord("arena")).speaker === "Speaker 4");
  check("the row is quiet again", (await addSpeakerHint(page)) === "");
  await page.click(addSpeakerButton);
  await tracksAre("Ana, Speaker 2, Speaker 3, Speaker 4, Speaker 5, Add Speaker, Audio, Laughter");
  await combo(page, CTRL, "z");
  await combo(page, CTRL, "z");
  await tracksAre("Ana, Speaker 2, Speaker 3, Add Speaker, Audio, Laughter");
  console.log("ok  a click on Add Speaker adds one, and undo takes both back");

  await page.click(speakerSuggestion("Speaker 2", "Ben? 71%"));
  await tracksAre("Ana, Ben, Speaker 3, Add Speaker, Audio, Laughter");
  check("nothing is left to accept", !(await shows(page, acceptAllButton)));
  await combo(page, CTRL, "z");
  await page.click(acceptAllButton);
  await tracksAre("Ana, Ben, Speaker 3, Add Speaker, Audio, Laughter");
  console.log("ok  a suggestion is accepted in its header, or with Accept all");

  // A moved word is played once: the playhead only stands still at that word's end.
  let before = -1;
  const playhead = await until("the playhead to stand still", async () => {
    const [last, t] = [before, (await clipPlayhead(page)) ?? -1];
    before = t;
    await sleep(300);
    return t === last && t;
  });
  await page.click(mergeSpeakerButton("Speaker 3"));
  await see("the merge menu", openMenu("Merge Speaker 3 into"));
  await page.click(menuItem("Ana"));
  await tracksAre("Ana, Ben, Add Speaker, Audio, Laughter");
  check("an anonymous Speaker is merged without a question", (await theWord("wins")).speaker === "Ana");
  const after = await clipPlayhead(page);
  check(`the click in the menu does not reach the track under it: ${playhead}, then ${after}`, after === playhead);
  await page.click(mergeSpeakerButton("Ben"));
  await page.click(menuItem("Ana"));
  await see("the question which Person stays", openMenu("Which Person stays?"));
  await page.screenshot("merge");
  await page.click(`${openMenu("Which Person stays?")}${menuItem("Ben")}`);
  await tracksAre("Ben, Add Speaker, Audio, Laughter");
  console.log("ok  merging two named Speakers asks which Person stays");

  const zoomedOut = await rulerTimes(page);
  for (let i = 0; i < 6; i++) await page.key("+");
  await until("the words to show their text", async () => (await clipWords(page)).some((w) => w.showsText));
  check("zoomed in, no turn shows its text", (await clipTurnTexts(page)).length === 0);
  await pointer(to(await trackPoint(page, "Whole clip", 4, LENGTH_S)), down, to(await trackPoint(page, "Whole clip", 39, LENGTH_S)), up);
  const end = await until("the end of the clip", async () => {
    const times = await rulerTimes(page);
    return times.at(-1) === LENGTH_S && times;
  });
  check(`a drag on the strip pans: ${end[0]}–${end.at(-1)} of ${zoomedOut[0]}–${zoomedOut.at(-1)}`, end[0] > 30);
  await page.screenshot("zoomed in");

  await until("the edits to be stored", () => [...fireshare.clips.values()].some((c) => c.correction?.transcript.speakers.length === 1));
  await page.key(ESC);
  await page.key(ESC);
  await until("the recording again", () => recordingIsReady(page));

  const second = fireshare.uploads.find((u) => u.title === SECOND)?.videoId ?? "";
  Object.assign(fireshare.clips.get(second)!, { scribe: "running", transcript: null, reviewState: null, duration: null });
  await page.click(reviewChip(SECOND));
  await see("Transcribing…", transcript("Transcribing…"));
  await tracksAre("Audio, Laughter");
  check("without a transcript there is nothing to accept", !(await shows(page, acceptAllButton)));
  await until("the clip's length", async () => (await rulerTimes(page)).length > 0);
  for (const [name, t] of [["Audio", 3], ["Whole clip", 5]] as const) {
    await click(await trackPoint(page, name, t, LAUGHTER_END_S));
    await until(`a click on ${name} to seek`, async () => close((await clipPlayhead(page)) ?? -1, t, 0.3));
  }
  console.log("ok  Audio and the strip seek without a transcript");
  await page.screenshot("no transcript");
  await page.key(ESC);
  await until("the recording again", () => recordingIsReady(page));

  // The first clip again, as the badge of one that is being transcribed doesn't open it.
  const file = storedRecords().find((r) => r.title === FIRST)?.clip;
  if (!file) throw new Error("the first highlight has no clip");
  rmSync(file);
  const first = fireshare.uploads.find((u) => u.title === FIRST)?.videoId ?? "";
  Object.assign(fireshare.clips.get(first)!, { scribe: "running", transcript: null, correction: null, laughter: [], duration: null, video: null });
  await page.click(reviewChip(FIRST));
  await see("the reason in the video's place", clipPlayer("There is no video file for this clip."));
  await tracksAre("Laughter");
  check("with neither video nor transcript the tracks are blank", (await clipPlayhead(page)) === null && (await rulerTimes(page)).length === 0);
  await page.screenshot("unknown length");
}

export default { fireshare: { tags: [], games: [], uploadedClip: () => ({ transcript: structuredClone(TRANSCRIPT), duration: LENGTH_S, laughter: [{ start: 12, end: LAUGHTER_END_S }] }) }, steps } satisfies Part;
