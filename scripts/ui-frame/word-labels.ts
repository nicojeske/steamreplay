// The labels of small words on the clip editor's tracks: where they are, that they stay there while the
// view pans, their marks, and that the pointer does the same on a label as on its block.

import type { FireshareMock } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, check, until, ALT, CTRL, ENTER, ESC, SHIFT, TAB, combo } from "../ui-driver.ts";
import { type WordLabel, cutWord, selectedWordAcross, transcriptFieldText, transcriptWord, clipTracks, clipTracksScroll, cutBlockTexts, draggedWordLabels, wordLabelsPastTheEnd, clipPlayhead, clipWords, jobsTabs, menuItem, reviewEntry, tab, transcript, trackPoint, seer, wordField, wordFieldText } from "../ui-finders.ts";
import { clip } from "../ui-review.ts";

const LENGTH_S = 12;
/** How long the mock's video really is. */
const VIDEO_S = 6;
const FAST = "das hab ich dir doch schon gesagt also echt jetzt";
/** Ten words of 0.12 s in Ana's fast stretch, the fourth unsure; Ben talks over it. All but the last within the 6 s video. */
const TRANSCRIPT = {
  language: "de",
  speakers: [
    { label: "speaker_0", name: "Ana", person_id: 1, status: "confirmed" as const, score: null, has_voice: true },
    { label: "speaker_1", name: "Ben", person_id: 2, status: "confirmed" as const, score: null, has_voice: true },
  ],
  words: [
    ...FAST.split(" ").map((text, i) => ({ text, start: 2 + i * 0.16, end: 2.12 + i * 0.16, speaker: "speaker_0", logprob: -0.1, ...(text === "dir" && { logprob: -2, unsure: true }) })),
    { text: "warte", start: 2.3, end: 2.4, speaker: "speaker_1", logprob: -0.1 },
    // Three so short and close that the third has no room for a label.
    ...["eigentlich", "natürlich", "trotzdem"].map((text, i) => ({ text, start: 5 + i * 0.05, end: 5.04 + i * 0.05, speaker: "speaker_1", logprob: -0.1 })),
    // A block wide enough for the times that show while its edge is dragged, but not for its word.
    { text: "Donaudampfschifffahrt", start: 6, end: 6.9, speaker: "speaker_1", logprob: -0.1 },
    { text: "ausgeschlafen", start: 8, end: 9.6, speaker: "speaker_1", logprob: -0.1 },
    // At the clip's end: the last has no room for a label on either line.
    { text: "chicken", start: 11.8, end: 11.83, speaker: "speaker_1", logprob: -2, unsure: true },
    { text: "chicken2", start: 11.89, end: 11.92, speaker: "speaker_1", logprob: -0.1 },
    { text: "yes", start: 11.98, end: 12, speaker: "speaker_1", logprob: -0.1 },
  ],
};

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  const pointer = (...actions: object[]) => page.perform({ type: "pointer", id: "mouse", actions });
  const [down, up] = [{ type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }];
  const to = ({ x, y }: { x: number; y: number }) => ({ type: "pointerMove", x: Math.round(x), y: Math.round(y), duration: 100 });
  const theWord = async (text: string) => {
    const found = (await clipWords(page)).find((w) => w.text === text);
    if (!found) throw new Error(`no word "${text}"`);
    return found;
  };
  const label = async (text: string): Promise<WordLabel> => {
    const found = (await theWord(text)).wordLabel;
    if (!found) throw new Error(`"${text}" has no label`);
    return found;
  };
  const selected = async () => (await clipWords(page)).filter((w) => w.selected).map((w) => w.text).join(" ");
  const selectedIs = (texts: string) => until(`"${texts}" to be selected`, async () => (await selected()) === texts);

  await until("the list", async () => (await jobsTabs(page))[1]?.includes("1"), 30_000);
  await page.click(tab("To review"));
  await page.click(reviewEntry("Fast", "From others"));
  await see("the transcript", transcript("gesagt"));
  await until("the tracks", async () => (await clipWords(page)).length === TRANSCRIPT.words.length);
  await pointer(to(await trackPoint(page, "Ana", 2.7, LENGTH_S)));
  while ((await theWord("das")).width < 9.1) {
    const before = (await theWord("das")).width;
    await page.key("+");
    await until("the zoom", async () => (await theWord("das")).width > before);
  }

  const words = await clipWords(page);
  const wordLabels = words.flatMap((w) => (w.wordLabel ? [{ ...w.wordLabel, block: w }] : []));
  check(`every small word has its label: ${wordLabels.map((l) => l.text).join(" ")}`, wordLabels.length === 16 && wordLabels.every((l) => l.text === l.block.text && !l.block.showsText));
  // Without text in its block, a word is found by its tooltip.
  check("a word without room for a label has its tooltip", words.some((w) => w.text === "trotzdem" && !w.showsText && !w.wordLabel));
  check("a long word has its text inside", words.some((w) => w.text === "ausgeschlafen" && w.showsText && !w.wordLabel));
  check("each touches its own block", wordLabels.every((l) => l.left < l.block.x + l.block.width / 2 && l.right > l.block.x - l.block.width / 2));
  const overlaps = wordLabels.filter((a) => wordLabels.some((b) => a !== b && a.y === b.y && a.left < b.right && b.left < a.right));
  check("and none covers another", overlaps.length === 0);
  check("they lie above and below", wordLabels.some((l) => l.above) && wordLabels.some((l) => !l.above));
  const past = await wordLabelsPastTheEnd(page);
  check(`no label is cut off at the clip's end${past.length ? `: ${past.join(" ")}` : ""}`, past.length === 0);
  check("a word without room inside the clip has its tooltip", words.some((w) => w.text === "yes" && !w.showsText && !w.wordLabel));
  await page.screenshot("labels");

  const long = await theWord("Donaudampfschifffahrt");
  const rightEdge = { x: long.x + long.width / 2 - 2, y: long.y };
  await pointer(to(rightEdge), down, to({ x: rightEdge.x + 3, y: rightEdge.y }), to({ x: rightEdge.x + 6, y: rightEdge.y }));
  const live = (await clipWords(page)).filter((w) => /^\d+\.\d\d–\d+\.\d\d$/.test(w.text));
  check(`a retimed edge shows the live times in a block too narrow for its word: ${live.map((w) => w.text).join(" ")}`, live.length === 1 && live[0].wordLabel?.text === "Donaudampfschifffahrt");
  check("uncut", (await cutBlockTexts(page)).length === 0);
  await page.screenshot("live times");
  await pointer(up);
  await combo(page, CTRL, "z");
  await until("undo", async () => Math.abs((await theWord("Donaudampfschifffahrt")).width - long.width) < 0.1);

  type Places = Record<string, { above: boolean; offset: number }>;
  const places = async (): Promise<Places> => Object.fromEntries((await clipWords(page)).flatMap(({ text, wordLabel: l }) => (l ? [[text, { above: l.above, offset: l.offset }]] : [])));
  /** The labels in `a` that are gone or elsewhere in `b`. */
  const moved = (a: Places, b: Places) => Object.keys(a).filter((text) => a[text].above !== b[text]?.above || Math.abs(a[text].offset - b[text].offset) > 0.2).join(" ");
  const before = await places();
  const from = (await theWord("das")).x;
  const strip = await trackPoint(page, "Whole clip", 2.7, LENGTH_S);
  await pointer(to(strip), down, to({ x: strip.x + 12, y: strip.y }), up);
  await until("the view to pan", async () => (await theWord("das")).x !== from);
  const panned = moved(before, await places());
  check(`a pan leaves the labels where they are${panned && `, but not: ${panned}`}`, panned === "");

  await pointer(to(await label("schon")), down, up);
  await selectedIs("schon");
  const [plain, marked, unsure] = [await label("doch"), await label("schon"), await label("dir")];
  check("a selected word's label has another background", marked.background !== plain.background);
  check("an unsure word's label has a line", unsure.line !== "none" && plain.line === "none");
  await page.perform({ type: "key", id: "keys", actions: [{ type: "keyDown", value: SHIFT }] });
  await pointer(to(await label("echt")), down, up);
  await page.perform({ type: "key", id: "keys", actions: [{ type: "keyUp", value: SHIFT }] });
  await selectedIs("schon echt");
  console.log("ok  a click on a label selects its word, a Shift+click adds one");

  const still = await places();
  await pointer(to(await label("jetzt")), down, up, down, up);
  await until("a double-click to open the word's field", () => wordField(page));
  check("the word being typed has no label, the others keep theirs", moved(still, await places()) === "jetzt");
  await page.screenshot("typing");
  await page.key(ESC);
  await until("the field to close", async () => !(await wordField(page)));

  const edge = await theWord("jetzt");
  const grip = { x: edge.x + edge.width / 2 - 2, y: edge.y };
  await pointer(to(grip), down, to({ x: grip.x + 5, y: grip.y }), to({ x: grip.x + 10, y: grip.y }));
  const longer = await theWord("jetzt");
  check(`its label follows a dragged edge: ${edge.width.toFixed(1)}, then ${longer.width.toFixed(1)} px`, longer.width > edge.width + 5 && longer.wordLabel !== null && Math.abs(longer.wordLabel.x - longer.x) <= 1);
  await pointer(up);
  await combo(page, CTRL, "z");
  await until("undo", async () => Math.abs((await theWord("jetzt")).width - edge.width) < 0.1);

  const at = await label("jetzt");
  const x = (await theWord("jetzt")).x;
  await pointer(to(at), down, to({ x: at.x + 30, y: at.y }), to({ x: at.x + 60, y: at.y }));
  const dragged = await theWord("jetzt");
  check(`its label follows a drag: ${dragged.x - x} px`, Math.abs(dragged.x - x - 60) <= 2 && dragged.wordLabel !== null && Math.abs(dragged.wordLabel.x - dragged.x) <= 1);
  const rowHeight = (await clipTracks(page))[0].height;
  const ben = (await clipTracks(page)).findIndex((t) => t.name === "Ben") - (await clipTracks(page)).findIndex((t) => t.name === "Ana");
  await pointer(to({ x: at.x + 60, y: at.y + rowHeight * ben }));
  await page.screenshot("dragging");
  await pointer(to(await trackPoint(page, "Add Speaker", 5, LENGTH_S)));
  check("also onto Add Speaker", (await theWord("jetzt")).wordLabel !== null);
  await page.screenshot("onto Add Speaker");
  await pointer(to({ x: at.x + 60, y: at.y + rowHeight * ben }));
  await pointer(up);
  await until("the word on Ben's track", async () => (await theWord("jetzt")).speaker === "Ben");
  check("with its label", (await label("jetzt")).text === "jetzt");
  await until("the move to be stored", () => fireshare.clips.get("c1")!.correction?.transcript.words.find((w) => w.text === "jetzt")?.speaker === "speaker_1");
  await combo(page, CTRL, "z");
  await until("undo", async () => (await theWord("jetzt")).speaker === "Ana");

  // Several small words onto Add Speaker.
  const shift = (type: "keyDown" | "keyUp") => page.perform({ type: "key", id: "keys", actions: [{ type, value: SHIFT }] });
  await pointer(to(await label("dir")), down, up);
  await shift("keyDown");
  for (const text of ["doch", "schon", "gesagt", "warte"]) await pointer(to(await label(text)), down, up);
  await shift("keyUp");
  await until("the five words of both Speakers to be selected", async () => (await selected()).split(" ").sort().join(" ") === "dir doch gesagt schon warte");
  const addSpeaker = async () => (await clipTracks(page)).find((t) => t.name === "Add Speaker")!.height;
  const others = async () => (await clipWords(page)).filter((w) => !w.selected).map((w) => `${w.text} ${w.y}`).join(",");
  const [rest, low] = [await others(), await addSpeaker()];
  const scrolled = await clipTracksScroll(page);
  const from4 = await label("schon");
  await pointer(to(from4), down, to({ x: from4.x + 10, y: from4.y + 30 }), to(await trackPoint(page, "Add Speaker", 2.7, LENGTH_S)));
  const over = await draggedWordLabels(page);
  check(`dragged onto Add Speaker, the words of both Speakers keep a readable label: ${over.count}${over.covering.length ? `, but ${over.covering.join("; ")}` : ""}`, over.count === 5 && over.covering.length === 0);
  check("the Speakers' rows don't move", (await others()) === rest);
  check(`Add Speaker is as high as a Speaker's row: ${await addSpeaker()} px`, low === 26 && (await addSpeaker()) === rowHeight);
  check("and no scrollbar comes", (await clipTracksScroll(page)) === scrolled);
  await page.screenshot("five words onto Add Speaker");
  await pointer(to(from4));
  check("off the row, it is low again", (await addSpeaker()) === low);
  await pointer(up);
  await page.key(ESC);

  // Z on a word shorter than a third of the lane at the deepest zoom.
  await pointer(to(await label("natürlich")), down, up);
  await selectedIs("natürlich");
  const wide = (await theWord("natürlich")).width;
  await combo(page, ALT, "z");
  await until("Z to stop at 1200 px per second", async () => Math.abs((await theWord("natürlich")).width - 0.04 * 1200) < 0.5);
  check("the word has its label there", (await theWord("natürlich")).wordLabel !== null);
  await page.key("n");
  await until("a letter to open the word's field", async () => (await wordFieldText(page)) === "n");
  check("the word being typed has no label at that zoom", (await theWord("natürlich")).wordLabel === null);
  await page.screenshot("typing at 1200 px per second");
  await page.key(ESC);
  await until("the label back", async () => (await theWord("natürlich")).wordLabel !== null);
  await combo(page, ALT, "z");
  await until("Z to go back", async () => Math.abs((await theWord("natürlich")).width - wide) < 0.1);
  await pointer(to(await label("jetzt")), down, up);

  for (let i = 0; i < 12; i++) await page.key("+");
  await until("the deepest zoom", async () => Math.abs((await theWord("das")).width - 0.12 * 1200) < 0.5);
  check("at 1200 px per second every word can be read, Ana's in their blocks", (await clipWords(page)).every((w) => (w.speaker === "Ana" ? w.showsText : w.showsText || w.wordLabel)));
  await page.screenshot("1200 px per second");

  // Zoomed in, where a second shows not even whole: the keys bring their word into view.
  const zoomed = (await theWord("das")).width;
  const inView = async (text: string, how: string) => {
    await until(`"${text}" selected ${how}`, async () => (await selected()) === text);
    check(`${how}, "${text}" is wholly in view`, await selectedWordAcross(page));
  };
  await page.key(ESC);
  await selectedIs("");
  await pointer(to(await trackPoint(page, "Whole clip", 0.1, LENGTH_S)), down, up);
  await page.key("j");
  await inView("dir", "with J");
  await combo(page, ALT, "j");
  await inView("chicken", "with Alt+J");
  await combo(page, ALT, "k");
  await inView("dir", "with Alt+K");
  await page.key(ENTER);
  await until("the field", () => wordField(page));
  for (const next of ["doch", "schon", "gesagt", "also", "echt"]) {
    await page.key(TAB);
    await inView(next, "with Tab from field to field");
  }
  await page.screenshot("tabbed along");
  await page.key(ESC);

  const half = await cutWord(page);
  check(`a word is cut off by the lane's edge: ${half?.text}`, half !== null);
  const still2 = (await theWord("das")).x;
  await pointer(to(half!), down, up);
  await until("its selection", async () => (await selected()) !== "echt");
  check("a click on a word that shows in part leaves the lane where it is", Math.abs((await theWord("das")).x - still2) <= 1);
  await page.key(ESC);

  await page.click(transcriptWord("dir"));
  await inView("dir", "clicked in the transcript");
  await page.key(ENTER);
  await until("the field in the transcript", async () => (await transcriptFieldText(page)) === "dir");
  for (let i = 0; i < 4; i++) await page.key(TAB);
  await inView("also", "with Tab in the transcript");
  await page.key(ESC);

  // Such a move is not a pan by hand: Z still goes back.
  for (let i = 0; i < 4; i++) await page.key("-");
  const out = (await theWord("das")).width;
  await combo(page, ALT, "z");
  await until("Z to zoom in", async () => (await theWord("das")).width > out * 2);
  await combo(page, ALT, "j");
  await until("the next unsure word", async () => (await selected()) === "chicken");
  // "chicken" lies past the end of the video, which stops there. Until the video has said so, the playhead is at
  // the word, and Z, which goes back around the playhead if that has left the view, would end up at the clip's end.
  await until("the playhead at the video's end", async () => (await clipPlayhead(page)) === VIDEO_S);
  await combo(page, ALT, "z");
  await until("Z after Alt+J to go back to the view before", async () => Math.abs((await theWord("das")).width - out) < 0.5);
  check(`Z goes back after the keys moved the lane (zoomed in, "das" was ${zoomed.toFixed(0)} px wide)`, true);

  // At the end: after a right-click, this driver sends no pointer presses and other keys, on blocks too.
  await pointer(to(await label("eigentlich")), { type: "pointerDown", button: 2 }, { type: "pointerUp", button: 2 });
  await see("a right-click's menu", menuItem("Edit text", true));
  await selectedIs("eigentlich");
}

export default {
  fireshare: { tags: [], games: [], clips: { c1: { ...clip("Fast", "ana", 1), duration: LENGTH_S, transcript: TRANSCRIPT } } },
  steps,
} satisfies Part;
