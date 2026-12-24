// The timeline's tracks: names, counts and eyes; a click, a drag and a selection's end on any track;
// the strip of the whole recording.

import type { Part } from "../ui-check-frame.ts";
import { close } from "../ui-cutting.ts";
import { type Page, RECORDING_ID, check, until, ENTER } from "../ui-driver.ts";
import {
  button,
  focusBlock,
  hoverCardText,
  playheadSeconds,
  recording,
  recordingIsReady,
  rulerTimes,
  seconds,
  selectedHighlightRow,
  selectionTimes,
  trackBlocks,
  trackPoint,
  tracks,
} from "../ui-finders.ts";

/** A hidden or empty track. */
const THIN = 18;

async function steps(page: Page) {
  const heightOf = async (name: string) => (await tracks(page)).find((t) => t.name === name)?.height ?? 0;
  /** Presses at `from` and, with `to`, drags there. */
  const mouse = (from: { x: number; y: number }, to?: { x: number; y: number }) =>
    page.perform({
      type: "pointer",
      id: "mouse",
      actions: [
        { type: "pointerMove", ...from },
        { type: "pointerDown", button: 0 },
        ...(to ? [{ type: "pointerMove", x: Math.round((from.x + to.x) / 2), y: to.y, duration: 100 }, { type: "pointerMove", ...to, duration: 100 }] : []),
        { type: "pointerUp", button: 0 },
      ],
    });
  const times = async () => (await selectionTimes(page)).map(seconds);

  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  const shown = await until("the moment", async () => {
    const all = await tracks(page);
    return all[1]?.count === "1" && all;
  });
  check(`the tracks: ${shown.map((t) => `${t.name} ${t.count}`).join(", ")}`, /^Highlights 2,(Loud m|M)oments 1,Exports 0,Markers 0$/.test(shown.map((t) => `${t.name} ${t.count}`).join()));
  check("those with nothing on them are thin", shown[2].height === THIN && shown[3].height === THIN && shown[0].height > THIN);

  await page.click(button("Hide Highlights"));
  await until("the Highlights track to be thin", async () => (await heightOf("Highlights")) === THIN);
  await page.reload();
  await until("the tracks after a reload", async () => (await tracks(page)).length > 0, 30_000);
  check("a hidden track stays hidden after a reload", (await heightOf("Highlights")) === THIN);
  await page.click(button("Show Highlights"));
  await until("the recording after a reload", () => recordingIsReady(page).catch(() => false), 30_000);

  await mouse(await trackPoint(page, "Highlights", 22));
  await until("the clicked highlight", async () => (await selectedHighlightRow(page))?.title === "Second seeded moment");
  await page.key("k");
  check("a click on a highlight selects it and its range", (await times()).join() === "18,26");
  const blocks = await trackBlocks(page, "Highlights");
  check(`the blocks: ${blocks.map((b) => b.label).join("; ")}`, blocks.length === 2 && blocks.every((b) => b.width >= 4 && b.title !== "" && b.label.startsWith(b.title)));
  check("the block of the selected row is selected", blocks.filter((b) => b.selected).map((b) => b.title).join() === "Second seeded moment");
  const card = await until("the hover card", () => hoverCardText(page));
  check(`the card at the pointer: ${card.replaceAll("\n", " / ")}`, /Second seeded moment[\s\S]*rank \d of 5 · pending/.test(card));
  const other = blocks.find((b) => !b.selected)!.title;
  await focusBlock(page, "Highlights", other);
  await page.key(ENTER);
  await until("the highlight picked with Enter", async () => (await selectedHighlightRow(page))?.title === other);
  await page.key("k");
  console.log("ok  Enter on a block selects it");
  await mouse(await trackPoint(page, "Highlights", 22));
  await until("the clicked highlight again", async () => (await selectedHighlightRow(page))?.title === "Second seeded moment");
  await page.key("k");
  await page.key("+");
  await page.key("+");
  const before = await rulerTimes(page);
  const at = await trackPoint(page, "Highlights", 10);
  await mouse(at, { x: at.x + 150, y: at.y });
  await until("the view to move", async () => (await rulerTimes(page))[0] < before[0]);
  check("a drag on the Highlights track pans and selects nothing", (await selectedHighlightRow(page))?.title === "Second seeded moment");

  await mouse(await trackPoint(page, "Whole recording", 20), await trackPoint(page, "Whole recording", 59));
  await until("the end of the recording", async () => (await rulerTimes(page)).at(-1) === 60);
  console.log("ok  a drag on the strip pans");
  await page.key("0");
  await until("all of the recording", async () => (await rulerTimes(page))[0] === 0);

  // On a thin track, which has nothing on it.
  await mouse(await trackPoint(page, "Markers", 26), await trackPoint(page, "Markers", 35));
  const [from, to] = await times();
  check(`the selection's end is dragged on the Markers track: ${from}–${to}`, from === 18 && close(to, 35, 0.2));
  await mouse(await trackPoint(page, "Exports", 45));
  await until("the playhead at the click on an empty track", async () => close(await playheadSeconds(page), 45, 0.2));
  await page.screenshot("tracks");
}

export default { steps } satisfies Part;
