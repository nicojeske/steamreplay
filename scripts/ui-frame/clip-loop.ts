// The loop of the clip editor: it repeats the selected words, takes new times and another selection over,
// goes on while a word is typed, and is off in the next clip.

import { type FireshareMock, sampleVideo } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, check, combo, sleep, typeAtOnce, until, ALT, CTRL, ENTER, ESC, KEYS, SHIFT } from "../ui-driver.ts";
import {
  button,
  buttonDown,
  buttonUp,
  clipBar,
  clipBarButton,
  clipMessage,
  clipVideoShows,
  loopButton,
  loopIsOn,
  menuItem,
  mouser,
  moveTo,
  press,
  reviewEntry,
  seer,
  shortcutText,
  tab,
  transcript,
  watchClipPlayhead,
  wordField,
  wordFieldText,
  wordFinder,
} from "../ui-finders.ts";
import { clip } from "../ui-review.ts";

const [FIRST, SECOND, SILENT] = ["Looping one", "Looping two", "Without sound"];
const SPEED = button("Playback speed");

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  const theWord = wordFinder(page);
  const pointer = mouser(page);
  const at = async (text: string) => moveTo(await theWord(text), 0);
  const click = async (text: string) => pointer(await at(text), ...press());
  /** Where the playhead was during `ms`, and how often it came back. */
  const watch = async (ms: number) => {
    const seen = await watchClipPlayhead(page, ms);
    const times = seen.map((s) => s.t);
    return {
      from: Math.min(...times),
      to: Math.max(...times),
      repeats: times.filter((t, i) => i > 0 && t < times[i - 1] - 0.03).length,
      playing: seen.every((s) => s.playing),
    };
  };
  /** The playhead goes from `from` to `end` and back, at least twice, with 0.4 s between. */
  const loops = async (what: string, from: number, end: number) => {
    const round = (end - from + 0.4) * 1000;
    const within = (seen: { from: number; to: number }) => Math.abs(seen.from - from) < 0.035 && Math.abs(seen.to - end) < 0.015;
    // The first round starts late: with a silence, after 0.7 s if the times changed just before, and on a busy PC the sound takes a second or two to read.
    await until(`${what}: the first repeat`, async () => {
      const seen = await watch(1.3 * round);
      return seen.repeats > 0 && within(seen);
    });
    const seen = await watch(2.6 * round);
    check(`${what}: ${JSON.stringify(seen)}`, seen.playing && seen.repeats >= 2 && seen.repeats <= 3 && within(seen));
  };
  const rests = async (what: string) => {
    const seen = await watch(700);
    check(`${what}: ${JSON.stringify(seen)}`, !seen.playing && seen.from === seen.to);
  };
  const opened = async (title: string) => {
    await see("the clip", clipBar(title));
    await see("its transcript", transcript("knap"));
    await until("its video", () => clipVideoShows(page));
  };

  await see("To review", tab("To review"));
  await page.click(tab("To review"));
  await page.click(reviewEntry(FIRST, "From others"));
  await opened(FIRST);

  // Without a selection it says what to do, and playback is as ever.
  await combo(page, ALT, "l");
  await see("why nothing repeats", clipMessage("Select words to loop them"));
  check("the button shows that it is on", await loopIsOn(page));
  await rests("nothing plays by itself");
  await page.key(" ");
  await sleep(300);
  const free = await watch(1_500);
  check(`without a selection the clip just plays: ${JSON.stringify(free)}`, free.repeats === 0 && free.to - free.from > 1);
  await page.key(" ");
  await page.key("l");
  await until("a plain L to switch it off", async () => !(await loopIsOn(page)));

  await click("war");
  await rests("without the loop a click on a word plays nothing");
  await combo(page, ALT, "l");
  await loops("Alt+L repeats the selected word", 0.8, 1.1);
  await page.screenshot("looping");

  for (const arrow of [KEYS.Right, KEYS.Left, KEYS.Left, KEYS.Left]) await combo(page, ALT, CTRL, arrow);
  await loops("a nudged end counts at once", 0.8, 1.08);

  // An edge under the pointer: the loop has the times that show, before and after the drop.
  const word = await theWord("war");
  const perSecond = word.width / 0.28;
  const edge = word.x + word.width / 2 - 2;
  await pointer(moveTo({ x: edge, y: word.y }, 0), buttonDown(), moveTo({ x: edge - 0.1 * perSecond, y: word.y }, 200));
  await loops("a dragged edge counts before it is dropped", 0.8, 0.98);
  await pointer(buttonUp());
  await loops("and after the drop nothing else plays", 0.8, 0.98);

  await page.key(" ");
  await rests("Space pauses it");
  check("the switch stays on", await loopIsOn(page));
  await page.key(" ");
  await loops("Space goes on", 0.8, 0.98);

  // One word right after another: the second doesn't wait, as changing times do. Waiting, its words would start and be cut off.
  await pointer(await at("knap"), ...press(), { type: "pause", duration: 200 }, await at("Ja"), ...press());
  const quick = (await watchClipPlayhead(page, 1_500)).map((s) => s.t);
  const first = quick.slice(0, quick.findIndex((t) => t > 2.75) + 1);
  check(
    `its words start once and are heard to the end: ${[...new Set(first)].join(" ")}`,
    first.length > 0 && first.every((t, i) => t >= 2.45 && (i === 0 || t >= first[i - 1] - 0.02)),
  );
  await loops("another word is looped at once", 2.5, 2.8);
  const hold = (type: "keyDown" | "keyUp") => page.perform({ type: "key", id: "keys", actions: [{ type, value: SHIFT }] });
  await hold("keyDown");
  await click("Mann");
  await hold("keyUp");
  await loops("several words are one span", 2.5, 3.2);
  const last = await theWord("Mann");
  const lastEdge = last.x + last.width / 2 - 2;
  await pointer(moveTo({ x: lastEdge, y: last.y }, 0), buttonDown(), moveTo({ x: lastEdge + 0.35 * perSecond, y: last.y }, 200));
  await loops("stretched together, they are looped as they show", 2.5, 3.55);
  await pointer(buttonUp());
  await loops("and stay so after the drop", 2.5, 3.55);
  await combo(page, CTRL, "z");
  await loops("an undo counts, too", 2.5, 3.2);

  await click("knap");
  await page.key(ENTER);
  await until("the word's field", () => wordField(page));
  await page.key("k");
  await loops("it goes on while a word is typed", 1.1, 1.6);
  await page.key("l");
  check("an L in the field is text", (await wordFieldText(page)) === "kl");
  await typeAtOnce(page, "einer ganzer Satz");
  await page.key(ENTER);
  const typed = await until("the typed words on Fireshare", () => {
    const words = fireshare.clips.get("c1")?.correction?.transcript.words ?? [];
    const first = words.findIndex((w) => w.text === "kleiner");
    return first >= 0 && words[first + 2]?.text === "Satz" && words.slice(first, first + 3);
  });
  await loops("words just typed are looped, all of them", typed[0].start, typed[2].end);
  await combo(page, CTRL, "z");
  await loops("an undo brings the loop back to the old word", 1.1, 1.6);

  // Paused near the end, then cut shorter: a playhead left past the word would be taken for the typed words' end.
  const playhead = async () => (await watch(0)).from;
  await until("the playhead near the word's end", async () => (await playhead()) >= 1.55);
  await page.key(" ");
  await rests("paused near the end");
  const knap = await theWord("knap");
  const knapEnd = knap.x + knap.width / 2 - 2;
  await pointer(moveTo({ x: knapEnd, y: knap.y }, 0), buttonDown(), moveTo({ x: knapEnd - 0.4 * perSecond, y: knap.y }, 200), buttonUp());
  await rests("the loop stays paused");
  const after = await playhead();
  check(`and the playhead is in the shorter word: ${after}`, after >= 1.1 && after <= 1.2);
  await page.screenshot("paused, then shorter");
  await page.key(ENTER);
  await until("the word's field", () => wordField(page));
  await page.key("a");
  await typeAtOnce(page, " b c");
  await page.key(ENTER);
  const short = await until("the three words on Fireshare", () => {
    const words = fireshare.clips.get("c1")?.correction?.transcript.words ?? [];
    const first = words.findIndex((w, i) => w.text === "a" && words[i + 1]?.text === "b" && words[i + 2]?.text === "c");
    return first >= 0 && words.slice(first, first + 3);
  });
  check(`typed over it, they don't run to where the loop was paused: ${short[2].end}`, short[2].end < 1.45);
  await combo(page, CTRL, "z");
  await combo(page, CTRL, "z");
  await page.key(" ");
  await loops("both undone, Space plays the old word", 1.1, 1.6);

  for (let i = 0; i < 3; i++) await page.click(SPEED);
  // The first round's silence.
  await sleep(800);
  // At 0.5× the words take 1 s, the silence 0.4 s as ever.
  const slow = await watch(3_000);
  check(`at 0.5× the words take twice as long: ${JSON.stringify(slow)}`, slow.repeats === 2 && Math.abs(slow.to - 1.6) < 0.015);
  for (let i = 0; i < 2; i++) await page.click(SPEED);

  await page.key(ESC);
  await rests("without a selection nothing repeats");
  await click("war");
  await loops("the next selected word is looped, as the switch stayed on", 0.8, 0.98);

  await page.click(loopButton);
  await until("the button to switch it off", async () => !(await loopIsOn(page)));
  await rests("switched off, it stops at once");
  const plain = await theWord("war");
  const end = plain.x + plain.width / 2 - 2;
  await pointer(moveTo({ x: end, y: plain.y }, 0), buttonDown(), moveTo({ x: end + 0.08 * perSecond, y: plain.y }), buttonUp());
  await sleep(700);
  await rests("without the loop a drop plays once");

  await combo(page, ALT, "l");
  await loops("on once more", 0.8, 1.06);
  await combo(page, ALT, "r");
  await see("Next clip", clipBarButton("Next clip"));
  await page.click(clipBarButton("Next clip"));
  await opened(SECOND);
  check("the loop is off in the next clip", !(await loopIsOn(page)));
  await click("war");
  await rests("and a selected word is quiet there");
  const saved = fireshare.clips.get("c1")?.correction?.transcript.words.find((w) => w.text === "war");
  check(`the first clip has the new time: ${saved?.end}`, Math.abs((saved?.end ?? 0) - 1.06) < 0.02);

  await page.click(button("Keyboard shortcuts"));
  await until("the loop in the shortcuts list", async () => (await shortcutText(page, "L / Alt+L"))?.startsWith("Loop the selected words"));
  await page.key(ESC);

  await page.click(reviewEntry(SILENT, "From others"));
  await opened(SILENT);
  await click("war");
  await until("the loop to be refused", async () => {
    await combo(page, ALT, "l");
    if (!(await loopIsOn(page))) return true;
    await combo(page, ALT, "l");
    return false;
  });
  await see("why there is no loop", clipMessage("No loop: this clip has no sound that can be read"));
  await page.screenshot("no sound");

  // At the end: after a right-click the driver holds the button down, and no word can be clicked any more.
  await page.click(reviewEntry(SECOND, "From others"));
  await opened(SECOND);
  await click("war");
  await combo(page, ALT, "l");
  await sleep(300);
  await page.key(" ");
  await pointer(await at("war"), ...press(2));
  await page.click(menuItem("Play these words"));
  await loops("Play these words is what the loop does, also if it was paused", 0.8, 1.1);
}

export default {
  fireshare: {
    clips: { c1: clip(FIRST, "tim", 1), c2: clip(SECOND, "tim", 2), c3: clip(SILENT, "ana", 3, { video: sampleVideo({ sound: false }) }) },
  },
  steps,
} satisfies Part;
