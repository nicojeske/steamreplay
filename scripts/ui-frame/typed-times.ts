// The times typed words get, in all four places: over a word with the playhead past it, in a drawn block,
// after a word and as a line. Each selects exactly the words typed, and one undo takes it back.

import type { FireshareMock } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, check, combo, typeAtOnce, until, CTRL, ENTER, ESC, TAB } from "../ui-driver.ts";
import { addLineButton, clipPlayhead, clipVideoShows, clipWords, menuItem, reviewEntry, seer, tab, trackPoint, transcript, transcriptFieldText, transcriptWord, wordField, wordFieldText } from "../ui-finders.ts";
import { clip } from "../ui-review.ts";

const LENGTH_S = 6;
const BEFORE = "Das war knap Ja Mann";

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  const pointer = (...actions: object[]) => page.perform({ type: "pointer", id: "mouse", actions });
  const press = (button: number) => [{ type: "pointerDown", button }, { type: "pointerUp", button }];
  const to = ({ x, y }: { x: number; y: number }) => ({ type: "pointerMove", x: Math.round(x), y: Math.round(y), duration: 100 });
  const theWord = async (text: string) => {
    const found = (await clipWords(page)).find((w) => w.text === text);
    if (!found) throw new Error(`no word "${text}"`);
    return found;
  };
  const texts = async () => (await clipWords(page)).map((w) => w.text).join(" ");
  const selectedIs = (wanted: string) => until(`exactly "${wanted}" to be selected`, async () => (await clipWords(page)).filter((w) => w.selected).map((w) => w.text).join(" ") === wanted);
  /** The words `typed` as Fireshare has them, once all of `speaker`'s are there. */
  const saved = async (typed: string, speaker: string) => {
    const wanted = typed.split(" ");
    return until(`"${typed}" on Fireshare`, () => {
      const own = fireshare.clips.get("c1")!.correction?.transcript.words.filter((w) => w.speaker === speaker) ?? [];
      const from = own.findIndex((_, i) => wanted.every((text, k) => own[i + k]?.text === text));
      return from >= 0 && own.slice(from, from + wanted.length);
    });
  };
  const near = (a: number, b: number, tolerance = 0.002) => Math.abs(a - b) <= tolerance;
  const undone = async () => {
    await combo(page, CTRL, "z");
    await until("one undo to take it back", async () => (await texts()) === BEFORE);
  };

  await see("To review", tab("To review"));
  await page.click(tab("To review"));
  await page.click(reviewEntry("Typed", "From others"));
  await see("the transcript", transcript("knap"));
  await until("the tracks", async () => (await texts()) === BEFORE);
  await until("the clip's video", () => clipVideoShows(page), 30_000);

  // Over "Mann" (2.8 to 3.2), after listening on past its end.
  await pointer(to(await theWord("Mann")), ...press(0));
  await selectedIs("Mann");
  await page.key(" ");
  await until("the clip to play past the word", async () => ((await clipPlayhead(page)) ?? 0) >= 3.8);
  await page.key(" ");
  let playhead = -1;
  await until("the clip to stop", async () => {
    const [was, now] = [playhead, (await clipPlayhead(page)) ?? 0];
    playhead = now;
    return was === now;
  });
  const sentence = "das war doch wirklich richtig knapp";
  await typeAtOnce(page, sentence);
  await page.key(ENTER);
  await selectedIs(sentence);
  const over = await saved(sentence, "speaker_1");
  check(`typed over a word, they go from its start to the playhead at ${playhead} s`, near(over[0].start, 2.8) && near(over[5].end, playhead, 0.1));
  check("without pauses", over.slice(1).every((w, i) => w.start === over[i].end));
  const length = (w: { start: number; end: number }) => w.end - w.start;
  check("a long word gets more time than a short one", near(length(over[3]) / length(over[0]), 6 / 2.5, 0.05));
  await page.screenshot("typed over a word");

  // Selected as they are, their outer edge stretches them together.
  const last = await theWord("knapp");
  const edge = { x: last.x + last.width / 2 - 2, y: last.y };
  const [zero, whole] = [await trackPoint(page, "Ana", 0, LENGTH_S), await trackPoint(page, "Ana", LENGTH_S, LENGTH_S)];
  const second = (whole.x - zero.x) / LENGTH_S;
  await pointer(to(edge), { type: "pointerDown", button: 0 }, to({ x: edge.x + second / 2, y: edge.y }), to({ x: edge.x + second, y: edge.y }), { type: "pointerUp", button: 0 });
  await until("the stretched words on Fireshare", async () => (await saved(sentence, "speaker_1"))[5].end > over[5].end + 0.9);
  const stretched = await saved(sentence, "speaker_1");
  const scale = (stretched[5].end - 2.8) / (over[5].end - 2.8);
  check("dragging the end of the last one stretches all of them", stretched[0].start === 2.8 && stretched.every((w, i) => near(length(w), length(over[i]) * scale)));
  await selectedIs(sentence);
  await combo(page, CTRL, "z");
  await until("one undo to take only the stretch back", async () => near((await theWord("knapp")).width, last.width, 0.5) && (await texts()) !== BEFORE);
  await undone();
  await selectedIs("Mann");

  // With the playhead at the word, as after a click. Tab goes on to the next word.
  await pointer(to(await theWord("knap")), ...press(0));
  await selectedIs("knap");
  await typeAtOnce(page, "richtig knapp ne");
  await page.key(TAB);
  await until("the field of the next word", async () => (await wordFieldText(page)) === "Ja");
  await page.key(ESC);
  await selectedIs("Ja");
  const natural = await saved("richtig knapp ne", "speaker_0"); // 5.5 + 3.5 + 2 = 11 × 0.063 s
  check("without the playhead, they get the time the text needs", near(natural[0].start, 1.1) && near(natural[2].end, 1.793));
  await undone();

  // A block of a second on Ana's track, over Ben's words.
  const [from, end] = [await trackPoint(page, "Ana", 2.1, LENGTH_S), await trackPoint(page, "Ana", 3.1, LENGTH_S)];
  await pointer(to(from), { type: "pointerDown", button: 0 }, to({ x: (from.x + end.x) / 2, y: from.y }), to(end), { type: "pointerUp", button: 0 });
  await until("the block's field", () => wordField(page));
  await typeAtOnce(page, "also mein ja");
  await page.key(ENTER);
  await selectedIs("also mein ja");
  const drawn = await saved("also mein ja", "speaker_0");
  check("typed into a drawn block, they fill exactly that", near(drawn[0].start, 2.1, 0.02) && near(drawn[2].end, 3.1, 0.02));
  check("by their weights 4, 3 and 2", near(length(drawn[0]), (length({ start: drawn[0].start, end: drawn[2].end }) * 4) / 9));
  await page.screenshot("typed into a block");
  await undone();

  await pointer(to(await theWord("knap")), ...press(2));
  await page.click(menuItem("Insert word after", true));
  await until("the field after the word", () => wordField(page));
  await page.screenshot("inserting after a word");
  await typeAtOnce(page, "ja mein");
  await page.key(ENTER);
  await selectedIs("ja mein");
  const after = await saved("ja mein", "speaker_0");
  check("Insert word after gives them their natural length", near(after[0].start, 1.6) && near(after[1].start, 1.726) && near(after[1].end, 1.915));
  await undone();

  await page.click(addLineButton(2));
  await page.key("1");
  await typeAtOnce(page, "ja mein");
  await page.key(ENTER);
  await selectedIs("ja mein");
  const line = await saved("ja mein", "speaker_0");
  check("Add line does, too, from the end of the line above", near(line[0].start, 1.6) && near(line[1].end, 1.915));
  await page.screenshot("a line added");
  await undone();

  await page.click(transcriptWord("Ja"));
  await selectedIs("Ja");
  await typeAtOnce(page, "ach");
  await page.key(ENTER);
  await selectedIs("ach");
  await page.key("x");
  check("a word typed in the transcript is still edited there", (await transcriptFieldText(page)) === "x");
  await page.key(ESC);
  await undone();
  await page.click(transcriptWord("Mann"));
  await selectedIs("Mann");
  await typeAtOnce(page, "ach so ja");
  await page.key(ENTER);
  await selectedIs("ach so ja");
  check("several typed there get the same times", near((await saved("ach so ja", "speaker_1"))[0].start, 2.8));
}

export default { fireshare: { clips: { c1: clip("Typed", "tim", 1) } }, steps } satisfies Part;
