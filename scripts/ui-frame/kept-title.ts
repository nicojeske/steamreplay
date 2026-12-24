// A title typed in the approve picker is there when the picker opens again, the row keeping Claude's;
// the Highlights tab says how many are pending.

import type { Part } from "../ui-check-frame.ts";
import { type Page, RECORDING_ID, check, until, combo, CTRL, KEYS } from "../ui-driver.ts";
import {
  cutOffControls,
  focusedTitle,
  highlightRow,
  highlightRowByTitle,
  highlightsTabName,
  panelSize,
  recording,
  recordingIsReady,
  selectedHighlightRow,
} from "../ui-finders.ts";

const [FIRST, SECOND] = ["First seeded moment", "Second seeded moment"];
const TYPED = "Mine";

async function steps(page: Page) {
  const select = async (title: string) => {
    await page.click(highlightRow(title));
    await until(`${title} to be selected`, async () => (await selectedHighlightRow(page))?.title === title);
  };
  const openPicker = async () => {
    await page.key("a");
    return until("the picker", () => focusedTitle(page));
  };
  const closePicker = async () => {
    await page.key(KEYS.Esc);
    await until("the row's title again", async () => !!(await highlightRowByTitle(page, FIRST)));
  };
  const tabSays = (name: string) => until(`the tab to say ${name}`, async () => (await highlightsTabName(page)) === name);

  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  await tabSays("Highlights 2 pending");

  await select(FIRST);
  await openPicker();
  await combo(page, CTRL, "a");
  for (const c of TYPED) await page.key(c);
  await until("the typed title", async () => (await focusedTitle(page)) === TYPED);
  await closePicker();
  check("the row keeps Claude's title and isn't marked", (await highlightRowByTitle(page, FIRST))?.changed === false);
  check("Esc keeps the title", (await openPicker()) === TYPED);
  await select(SECOND);
  await select(FIRST);
  check("another row keeps the title", (await openPicker()) === TYPED);
  await closePicker();
  console.log("ok  a typed title is there again after Esc and after another row");

  await page.resize(960, 600);
  await until("the narrowest right column", async () => (await panelSize(page, "Highlights and Moments"))?.width === 300);
  const cut = await cutOffControls(page);
  check(`no control is cut off at 300 px${cut.length > 0 ? `: ${cut.join(", ")}` : ""}`, cut.length === 0);
  await page.screenshot("pending at 300 px");

  await page.key("x");
  await tabSays("Highlights 1 pending");
  await page.key("x");
  await tabSays("Highlights");
  console.log("ok  the tab counts the pending ones, and says nothing without any");

}

export default { steps } satisfies Part;
