// Stretching selected words on the clip editor's tracks: by the selection's outer edge and with
// Alt+Ctrl+arrows, one undo each; an edge inside the selection still changes one word.

import type { FireshareMock } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, check, combo, until, ALT, CTRL, ESC, KEYS, SHIFT } from "../ui-driver.ts";
import { button, clipBar, clipMessage, clipPlayhead, clipWords, mouser, moveTo, press, reviewEntry, seer, shortcutText, tab, trackPoint, transcript, wordFinder } from "../ui-finders.ts";
import { clip } from "../ui-review.ts";

const LENGTH_S = 6;
const word = (text: string, start: number, end: number, speaker = "speaker_0") => ({ text, start, end, speaker, logprob: -0.1 });
/** Ana's sentence has a pause after "das"; Ben talks over its end. */
const TRANSCRIPT = {
  language: "de",
  speakers: [
    { label: "speaker_0", name: "Ana", person_id: 1, status: "confirmed" as const, score: null, has_voice: true },
    { label: "speaker_1", name: "Ben", person_id: 2, status: "confirmed" as const, score: null, has_voice: true },
  ],
  words: [word("das", 1, 1.4), word("war", 1.6, 2), word("ja", 1.9, 2.4, "speaker_1"), word("knapp", 2, 2.6), word("Mann", 4.2, 4.8)],
};

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  const pointer = mouser(page);
  const [down, up] = press();
  const to = (x: number, y: number) => moveTo({ x, y }, 80);
  const shift = (type: "keyDown" | "keyUp") => page.perform({ type: "key", id: "keys", actions: [{ type, value: SHIFT }] });

  await see("To review", tab("To review"));
  await page.click(tab("To review"));
  await page.click(reviewEntry("Stretching", "From others"));
  await see("the clip", clipBar("Stretching"));
  await see("its transcript", transcript("knapp"));
  await until("the tracks", async () => (await clipWords(page)).length === TRANSCRIPT.words.length);

  const [zero, end] = [await trackPoint(page, "Ana", 0, LENGTH_S), await trackPoint(page, "Ana", LENGTH_S, LENGTH_S)];
  const pxPerSecond = (end.x - zero.x) / LENGTH_S;
  const find = wordFinder(page);
  /** Start and end of Ana's words as they are drawn, in seconds; found by their order, as a dragged block says its times. */
  const drawn = async () =>
    (await clipWords(page))
      .filter((w) => w.speaker === "Ana")
      .sort((a, b) => a.x - b.x)
      .map((w) => [(w.x - w.width / 2 - zero.x) / pxPerSecond, (w.x + w.width / 2 - zero.x) / pxPerSecond]);
  const near = (a: number[][], b: number[][]) => a.length === b.length && a.every((span, i) => span.every((t, k) => Math.abs(t - b[i][k]) < 1.6 / pxPerSecond));
  const lie = (what: string, wanted: number[][]) =>
    until(`${what} at ${JSON.stringify(wanted)}`, async () => near(await drawn(), wanted));
  const stored = (text: string) => fireshare.clips.get("c1")?.correction?.transcript.words.find((w) => w.text === text);
  const selected = async () => (await clipWords(page)).filter((w) => w.selected).map((w) => w.text).join(" ");
  const selects = (texts: string) => until(`"${texts}" to be selected`, async () => (await selected()) === texts);
  const select = async (...texts: string[]) => {
    // With nothing selected, Esc would close the editor.
    if (await selected()) await page.key(ESC);
    await selects("");
    for (const [i, text] of texts.entries()) {
      const at = await find(text);
      if (i === 1) await shift("keyDown");
      await pointer(to(at.x, at.y), down, up);
    }
    if (texts.length > 1) await shift("keyUp");
  };
  /** Presses the end (or start) edge of a word and drags it by `s` seconds, without letting go. */
  const dragEdge = async (text: string, edge: "start" | "end", s: number) => {
    const at = await find(text);
    const x = at.x + (edge === "end" ? at.width / 2 - 2 : 2 - at.width / 2);
    await pointer(to(x, at.y), down, to(x + (s * pxPerSecond) / 2, at.y), to(x + s * pxPerSecond, at.y));
  };
  const BEFORE = [[1, 1.4], [1.6, 2], [2, 2.6], [4.2, 4.8]];
  await pointer(to(zero.x + 5, zero.y));
  await lie("Ana's words", BEFORE);

  await select("das", "war", "knapp");
  await selects("das war knapp");
  await dragEdge("knapp", "end", 0.8);
  // 1.6 s become 2.4 s.
  const LONGER = [[1, 1.6], [1.9, 2.5], [2.5, 3.4], [4.2, 4.8]];
  await lie("while dragging, all three words and the pause", LONGER);
  check("nothing is stored before the drop", stored("knapp") === undefined);
  await page.screenshot("stretching");
  await pointer(up);
  await until("the stretch to be stored", () => Math.abs((stored("knapp")?.end ?? 0) - 3.4) < 0.02);
  await lie("after the drop, the words", LONGER);
  await selects("das war knapp");
  check("the start stayed, and Ben's word", stored("das")?.start === 1 && stored("ja")?.start === 1.9 && stored("ja")?.end === 2.4);
  await until("their span to have played once", async () => Math.abs(((await clipPlayhead(page)) ?? 0) - 3.4) < 0.15);
  await combo(page, CTRL, "z");
  await lie("one undo", BEFORE);

  await dragEdge("das", "start", -0.8);
  await lie("by the start", [[0.2, 0.8], [1.1, 1.7], [1.7, 2.6], [4.2, 4.8]]);
  await pointer(up);
  await selects("das war knapp");
  await combo(page, CTRL, "z");
  await lie("one undo", BEFORE);

  await dragEdge("knapp", "end", 3);
  await lie("up to Ana's next word, no further", [[1, 1.8], [2.2, 3], [3, 4.2], [4.2, 4.8]]);
  await pointer(up);
  await combo(page, CTRL, "z");
  await lie("one undo", BEFORE);

  await dragEdge("das", "end", 0.1);
  await pointer(up);
  await lie("an inner edge changes one word", [[1, 1.5], [1.6, 2], [2, 2.6], [4.2, 4.8]]);
  await selects("das");
  await combo(page, CTRL, "z");
  await lie("one undo", BEFORE);

  const nudgeEnd = (presses = 8) => page.perform({ type: "key", id: "keys", actions: [
    ...[CTRL, ALT, SHIFT].map((value) => ({ type: "keyDown", value })),
    ...Array.from({ length: presses }, () => [{ type: "keyDown", value: KEYS.Right }, { type: "keyUp", value: KEYS.Right }, { type: "pause", duration: 60 }]).flat(),
    ...[SHIFT, ALT, CTRL].map((value) => ({ type: "keyUp", value })),
  ] });
  await select("das", "war", "knapp");
  await nudgeEnd();
  await lie("eight presses of Alt+Ctrl+Shift+→", [[1, 1.5], [1.75, 2.25], [2.25, 3], [4.2, 4.8]]);
  await selects("das war knapp");
  await combo(page, CTRL, "z");
  await lie("one undo for all of them", BEFORE);

  await select("das", "war", "knapp");
  // 1.6 s of room, then three presses more.
  await nudgeEnd(35);
  await lie("a run of presses pushes on the neighbour it reaches", [[1, 1.84], [2.26, 3.09], [3.09, 4.35], [4.35, 4.8]]);
  await combo(page, CTRL, "z");
  await lie("one undo for the neighbour too", BEFORE);

  await select("das", "knapp");
  await nudgeEnd();
  await see("why a gap in the selection can't be stretched", clipMessage("Also select the words in between"));
  await select("war", "ja");
  await nudgeEnd();
  await see("why two Speakers can't", clipMessage("Select words of one Speaker"));
  await lie("nothing moved", BEFORE);

  await page.click(button("Keyboard shortcuts"));
  await until("the edge drag in the shortcuts list", async () => (await shortcutText(page, "Drag a word's edge"))?.includes("stretches them together"));
  check("and the keys", (await shortcutText(page, "Alt+Ctrl+← / Alt+Ctrl+→"))?.includes("stretch together") === true);
  await page.screenshot("shortcuts");
}

export default {
  fireshare: { tags: [], games: [], clips: { c1: { ...clip("Stretching", "ana", 1), duration: LENGTH_S, transcript: TRANSCRIPT } } },
  steps,
} satisfies Part;
