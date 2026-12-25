// Correcting clips without the mouse: a letter types over the one selected word, on its track and in the
// transcript; Alt+letter does the shortcuts; Z zooms to words and back; Ctrl+Enter opens the next clip.

import type { FireshareMock } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, check, combo, sleep, typeAtOnce, until, ALT, CTRL, ENTER, ESC, TAB } from "../ui-driver.ts";
import {
  focusFirstRecording,
  button,
  clipBar,
  clipBarButton,
  clipPlayhead,
  clipWords,
  dialog,
  goner,
  markReviewedKey,
  rulerTimes,
  seer,
  shortcutText,
  openReviewEntry,
  reviewEntry,
  tab,
  transcript,
  transcriptFieldText,
  transcriptWord,
  transcriptWords,
  wordField,
  wordFieldText,
} from "../ui-finders.ts";
import { clip } from "../ui-review.ts";

const [FIRST, SECOND, THIRD] = ["Typing one", "Typing two", "Typing three"];
const [ONE, TWO] = ["c1", "c2"];

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  const gone = goner(page);
  const texts = async () => (await clipWords(page)).map((w) => w.text).join(" ");
  const saysNow = (wanted: string) => until(`the words "${wanted}"`, async () => (await texts()) === wanted);
  const selected = async () => (await clipWords(page)).filter((w) => w.selected).map((w) => w.text).join(" ");
  const selects = (wanted: string) => until(`"${wanted}" to be selected`, async () => (await selected()) === wanted);
  const click = async (text: string) => {
    const at = (await clipWords(page)).find((w) => w.text === text);
    if (!at) throw new Error(`no word "${text}"`);
    await page.perform({ type: "pointer", id: "mouse", actions: [{ type: "pointerMove", x: at.x, y: at.y }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }] });
    await selects(text);
  };
  const state = (id: string) => fireshare.clips.get(id)?.reviewState;
  const stored = (id: string, words: string) => until(`"${words}" on the server`, () => fireshare.clips.get(id)?.correction?.transcript.words.map((w) => w.text).join(" ") === words);

  await see("To review", tab("To review"));
  await page.click(tab("To review"));
  await page.click(reviewEntry(FIRST, "From others"));
  await see("the first clip", clipBar(FIRST));
  await see("its transcript", transcript("knap"));
  await saysNow("Das war knap Ja Mann");

  // On the track, a word with a letter of each shortcut and more, typed in one go.
  await click("war");
  await typeAtOnce(page, "rmjknfzwar");
  check(`every letter lands in the word's field on its track: ${await wordFieldText(page)}`, (await wordFieldText(page)) === "rmjknfzwar");
  await page.screenshot("typed on the track");
  await page.key(ESC);
  await saysNow("Das war knap Ja Mann");
  check("Esc brings the old word back, still selected", (await selected()) === "war" && !(await wordField(page)));
  check("no letter was taken as a shortcut", state(ONE) === "awaiting_review");

  await typeAtOnce(page, "Größe");
  check("a capital, an umlaut and ß land, too", (await wordFieldText(page)) === "Größe");
  await page.key(ENTER);
  await saysNow("Das Größe knap Ja Mann");
  check("Enter keeps the word selected", (await selected()) === "Größe" && !(await wordField(page)));
  await stored(ONE, "Das Größe knap Ja Mann");
  for (const letter of ["ä", "ö", "ü", "ß", "Ä", "R"]) {
    await page.key(letter);
    check(`${letter} starts typing right after a correction`, (await wordFieldText(page)) === letter);
    await page.key(ESC);
    await until("the field to close", async () => !(await wordField(page)));
  }
  for (const other of ["5", ".", "#"]) await page.key(other);
  check("a digit and punctuation don't", !(await wordField(page)));
  await combo(page, CTRL, "z");
  await saysNow("Das war knap Ja Mann");
  console.log("ok  one undo takes the whole correction back");

  // In the transcript.
  await page.click(transcriptWord("Mann"));
  await selects("Mann");
  await typeAtOnce(page, "jemand");
  check(`every letter lands in the transcript's field: ${await transcriptFieldText(page)}`, (await transcriptFieldText(page)) === "jemand");
  await page.screenshot("typed in the transcript");
  await page.key(ESC);
  await until("the old word in the transcript", async () => (await transcriptWords(page)).join(" ") === "Das war knap Ja Mann");
  await typeAtOnce(page, "Manno");
  await page.key(ENTER);
  await until("the new word in the transcript", async () => (await transcriptWords(page)).join(" ") === "Das war knap Ja Manno");
  await page.key("x");
  check("the next letter opens the field in the transcript again", (await transcriptFieldText(page)) === "x");
  await page.key(ESC);
  await combo(page, CTRL, "z");
  await saysNow("Das war knap Ja Mann");
  await page.key(ESC);
  await selects("");

  // Tab goes on to the next word, which is the selected one then: what is typed after Enter is about it.
  for (const [where, select, fieldText] of [
    ["on the track", () => click("Das"), wordFieldText],
    ["in the transcript", () => page.click(transcriptWord("Das")), transcriptFieldText],
  ] as const) {
    await select();
    await selects("Das");
    await page.key("d");
    await page.key(TAB);
    await until(`the next word's field ${where}`, async () => (await fieldText(page)) === "war");
    await page.key(ENTER);
    await selects("war");
    await page.key("w");
    check(`after Tab and Enter, a letter types over the second word ${where}`, (await fieldText(page)) === "w");
    await page.key(ESC);
    await saysNow("d war knap Ja Mann");
    await combo(page, CTRL, "z");
    await saysNow("Das war knap Ja Mann");
    await page.key(ESC);
    await selects("");
  }

  // Z and back, by the ruler.
  const ruler = async () => (await rulerTimes(page)).join(" ");
  const whole = await ruler();
  await click("knap");
  await combo(page, ALT, "z");
  const near = await until("Alt+Z to zoom in", async () => (await ruler()) !== whole && ruler());
  const knap = (await clipWords(page)).find((w) => w.text === "knap");
  await page.screenshot("zoomed to a word");
  await combo(page, ALT, "z");
  await until("Alt+Z to go back", async () => (await ruler()) === whole);
  await page.key(ESC);
  await selects("");
  await page.key("z");
  await until("Z without a selection to take the word at the playhead", async () => (await ruler()) === near);
  check("it lies where it did before", (await clipWords(page)).find((w) => w.text === "knap")?.x === knap?.x);
  await page.key("+");
  const closer = await until("+ to zoom in", async () => (await ruler()) !== near && ruler());
  await page.key("z");
  await until("Z after a zoom by hand to zoom to the word again", async () => (await ruler()) === near && closer !== near);
  await page.key("0");
  await until("the whole clip", async () => (await ruler()) === whole);

  // From the start of the clip, all of it in one go without the mouse: the unsure word, reviewed, and on.
  await click("Das");
  await page.key(ESC);
  await selects("");
  await page.key("j");
  await selects("knap");
  check("Mark reviewed shows the key that works now", (await markReviewedKey(page)) === "Alt+R");
  await page.key("r");
  check("a plain R types", (await wordFieldText(page)) === "r");
  await combo(page, CTRL, ENTER);
  await sleep(300);
  check("Ctrl+Enter does nothing in the field", (await wordFieldText(page)) === "r");
  await see("the same clip", clipBar(FIRST));
  await page.key(ESC);
  await page.key(ESC);
  await selects("");
  await until("the plain key on Mark reviewed", async () => (await markReviewedKey(page)) === "R");

  await combo(page, CTRL, ENTER);
  await sleep(300);
  await see("Ctrl+Enter to do nothing before the review", openReviewEntry(FIRST, "From others"));
  await combo(page, ALT, "j");
  await selects("knap");
  check("the playhead is just before it", Math.abs(((await clipPlayhead(page)) ?? 0) - 0.7) < 0.11);
  await typeAtOnce(page, "knapp");
  await page.key(ENTER);
  await saysNow("Das war knapp Ja Mann");
  await combo(page, ALT, "r");
  await until("Alt+R to mark the clip reviewed", () => state(ONE) === "reviewed");
  await stored(ONE, "Das war knapp Ja Mann");
  await see("the key on Next clip", clipBarButton("Next clipCtrl+Enter"));
  await page.screenshot("reviewed");
  await combo(page, CTRL, ENTER);
  await see("Ctrl+Enter to open the next clip", clipBar(SECOND));
  await see("its transcript", transcript("knap"));

  await combo(page, ALT, "j");
  await selects("knap");
  await typeAtOnce(page, "knallhart");
  await page.key(ENTER);
  await saysNow("Das war knallhart Ja Mann");
  await combo(page, ALT, "r");
  await see("the key on Next clip", clipBarButton("Next clipCtrl+Enter"));
  check("a recording in the Library has the keyboard", await focusFirstRecording(page));
  await combo(page, CTRL, ENTER);
  await see("Ctrl+Enter on a list row to open the third clip", clipBar(THIRD));
  check("the second one is reviewed with its correction", state(TWO) === "reviewed");
  await stored(TWO, "Das war knallhart Ja Mann");

  await page.click(button("Keyboard shortcuts"));
  await until("the rule in the shortcuts list", async () => (await shortcutText(page, "Any letter"))?.includes("type over its text"));
  check("the list has a letter with and without Alt", (await shortcutText(page, "R / Alt+R")) === "Mark reviewed");
  check("and Ctrl+Enter", (await shortcutText(page, "Ctrl+Enter"))?.startsWith("Next clip") === true);
  await page.screenshot("shortcuts");
  await page.key(ESC);
  await gone("the list", dialog("Keyboard shortcuts"));
}

export default {
  fireshare: { clips: { [ONE]: clip(FIRST, "tim", 1), [TWO]: clip(SECOND, "tim", 2), c3: clip(THIRD, "ana", 3) } },
  steps,
} satisfies Part;
