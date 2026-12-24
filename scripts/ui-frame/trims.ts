// Trimming a suggestion: I, O and a dragged end are one step each for Undo, its row says "changed" and
// brings the original range back, also in the narrowest right column.

import type { Part } from "../ui-check-frame.ts";
import { close, seek } from "../ui-cutting.ts";
import { type Page, RECORDING_ID, check, until, combo, CTRL, SHIFT } from "../ui-driver.ts";
import {
  button,
  cutOffControls,
  highlightRow,
  highlightRowByTitle,
  inSight,
  panelSize,
  recording,
  recordingIsReady,
  rowButton,
  seconds,
  selectedHighlightRow,
  selectionTimes,
  shows,
  trackPoint,
} from "../ui-finders.ts";

const TITLE = "Second seeded moment";
const ORIGINAL = rowButton(TITLE, "Original range");

async function steps(page: Page) {
  /** Waits until the selection is `from`–`to` and the row is marked, or not. */
  const trimmedTo = (from: number, to: number, changed: boolean) =>
    until(`the selection ${from}–${to}${changed ? ", changed" : ""}`, async () => {
      const [inS, outS] = (await selectionTimes(page)).map(seconds);
      return close(inS, from, 0.2) && close(outS, to, 0.2) && (await highlightRowByTitle(page, TITLE))?.changed === changed;
    });
  const undo = () => combo(page, CTRL, "z");
  const redo = () => combo(page, CTRL, SHIFT, "z");

  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  await page.click(highlightRow(TITLE));
  await until("the row to be selected", async () => (await selectedHighlightRow(page))?.title === TITLE);
  await page.key("k");
  await trimmedTo(18, 26, false);
  check("an unchanged row offers no Original range", !(await shows(page, ORIGINAL)));

  await seek(page, 20);
  await page.key("i");
  await trimmedTo(20, 26, true);
  await seek(page, 24);
  await page.key("o");
  await trimmedTo(20, 24, true);
  const [from, over, to] = [await trackPoint(page, "Highlights", 24), await trackPoint(page, "Markers", 40), await trackPoint(page, "Markers", 30)];
  await page.perform({
    type: "pointer",
    id: "mouse",
    actions: [
      { type: "pointerMove", ...from },
      { type: "pointerDown", button: 0 },
      { type: "pointerMove", ...over, duration: 150 },
      { type: "pointerMove", ...to, duration: 150 },
      { type: "pointerUp", button: 0 },
    ],
  });
  await trimmedTo(20, 30, true);
  await undo();
  await trimmedTo(20, 24, true);
  await undo();
  await trimmedTo(20, 26, true);
  await undo();
  await trimmedTo(18, 26, false);
  console.log("ok  Ctrl+Z takes back the drag, O and I one by one, and the mark goes");
  for (const [inS, outS] of [[20, 26], [20, 24], [20, 30]]) {
    await redo();
    await trimmedTo(inS, outS, true);
  }
  console.log("ok  Ctrl+Shift+Z makes them again");

  await seek(page, 45);
  await page.key("i");
  await until("a selection outside the suggestion", async () => close(seconds((await selectionTimes(page))[0]), 45, 0.2));
  await undo();
  await trimmedTo(20, 30, true);
  console.log("ok  after an in point past its end, Ctrl+Z brings its range back");

  await page.resize(960, 600);
  await until("the narrowest right column", async () => (await panelSize(page, "Highlights and Moments"))?.width === 300);
  const cut = await cutOffControls(page);
  check(`no control is cut off at 300 px${cut.length > 0 ? `: ${cut.join(", ")}` : ""}`, cut.length === 0);
  await page.screenshot("changed at 300 px");
  await page.click(ORIGINAL);
  await trimmedTo(18, 26, false);
  await until("Original range to go", async () => !(await shows(page, ORIGINAL)));
  await undo();
  await trimmedTo(20, 30, true);
  console.log("ok  Original range is one step, which Ctrl+Z takes back");

  await undo();
  await undo();
  await undo();
  await trimmedTo(18, 26, false);
  await page.click(button("Unfold the panel"));
  await page.click(highlightRow(TITLE));
  await until("the row to be in sight", () => inSight(page, rowButton(TITLE, "Approve")));
  await seek(page, 20);
  await page.key("i");
  await trimmedTo(20, 26, true);
  await page.screenshot("low panel");
  await until("Approve to stay in sight below Original range", () => inSight(page, rowButton(TITLE, "Approve")));
  console.log("ok  above the unfolded Export, a trimmed row scrolls along, so that its buttons stay in sight");
}

export default { steps } satisfies Part;
