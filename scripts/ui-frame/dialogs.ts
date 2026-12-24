// Dialogs under a usable top bar, a toast's button under a dialog, and the shortcuts sheet, beside
// which the shortcuts act.

import type { Part } from "../ui-check-frame.ts";
import { combo, CTRL, ESC } from "../ui-cutting.ts";
import { type Page, RECORDING_ID, check, storedRecords, until } from "../ui-driver.ts";
import {
  button,
  dialog,
  dialogBox,
  focusInDialog,
  focusInShortcutSearch,
  highlightRow,
  middleOf,
  panelSize,
  railIcon,
  recording,
  recordingIsReady,
  selectedHighlightRow,
  shows,
  toast,
  toastsBox,
  windowTitle,
} from "../ui-finders.ts";

const TITLE = "First seeded moment";
const SETTINGS = dialog("Settings");
const SHORTCUTS = dialog("Keyboard shortcuts");
const BAR = 36;
const STATUS = 25;

async function steps(page: Page) {
  const see = (what: string, xpath: string) => until(what, () => shows(page, xpath));
  const gone = (what: string, xpath: string) => until(`${what} to go`, async () => !(await shows(page, xpath)));
  const selected = (title: string) => until(`"${title}" to be selected`, async () => (await selectedHighlightRow(page))?.title.includes(title));
  const status = () => storedRecords().find((r) => r.title === TITLE)?.status;

  const clickBlocked = async (xpath: string) =>
    page.perform({
      type: "pointer",
      id: "mouse",
      actions: [{ type: "pointerMove", ...(await middleOf(page, xpath)) }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }],
    });

  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));

  await combo(page, CTRL, ",");
  await see("the settings", SETTINGS);
  const box = await until("the settings to have opened", async () => {
    const b = await dialogBox(page);
    return b.width === 780 && b;
  });
  check(`they are 780×560, centred below the bar: ${JSON.stringify(box)}`, box.height === 560 && Math.abs(box.left - box.fromRight) <= 1 && Math.abs(box.top - BAR - box.fromBottom) <= 1);
  await page.doubleClick(windowTitle);
  await see("the bar to maximise the window", button("Restore"));
  await page.click(button("Restore"));
  await see("the window's button to restore it", button("Maximise"));
  await clickBlocked(button("Keyboard shortcuts"));
  check("the settings stay open, keep the keyboard, and block the bar's other buttons", (await shows(page, SETTINGS)) && (await focusInDialog(page)) && !(await shows(page, SHORTCUTS)));
  await page.screenshot("settings");
  // The dark layer lies over the icon.
  await clickBlocked(railIcon("Library"));
  await gone("the settings", SETTINGS);
  check("a click on the dark layer only closes the dialog", (await panelSize(page, "Library")) !== null);

  await page.click(highlightRow(TITLE));
  await selected(TITLE);
  await page.key("x");
  await see("the toast with Undo", toast("Ignored"));
  check("the suggestion is ignored", status() === "ignored");
  await combo(page, CTRL, ",");
  await see("the settings", SETTINGS);
  const toasts = await toastsBox(page);
  check(`under a dialog the toast is in the corner above the status bar: ${JSON.stringify(toasts)}`, toasts.fromRight === 8 && toasts.fromBottom > STATUS);
  await page.screenshot("toast under a dialog");
  await page.click(button("Undo"));
  await until("Undo to work", () => status() === "suggested");
  check("the settings are still open", await shows(page, SETTINGS));
  await page.key(ESC);
  await gone("the settings", SETTINGS);

  await page.click(button("Keyboard shortcuts"));
  await until("the search to have the keyboard", () => focusInShortcutSearch(page));
  const sheet = await until("the sheet to have opened", async () => {
    const b = await dialogBox(page);
    return b.fromRight === 0 && b;
  });
  check(`the sheet is 420 wide between the bars: ${JSON.stringify(sheet)}`, sheet.width === 420 && sheet.top === BAR && sheet.fromBottom === STATUS);
  await page.screenshot("shortcuts sheet");
  await page.click(windowTitle);
  await combo(page, CTRL, "b");
  await until("Ctrl+B to hide the Library beside the sheet", async () => (await panelSize(page, "Library")) === null);
  await page.click(railIcon("Library"));
  await until("a click to show it again", () => panelSize(page, "Library"));
  const before = (await selectedHighlightRow(page))?.title;
  await page.key("n");
  await until("N to go on to another suggestion", async () => {
    const now = (await selectedHighlightRow(page))?.title;
    return now !== undefined && now !== before;
  });
  check("the sheet is still open", await shows(page, SHORTCUTS));
  const selection = (await selectedHighlightRow(page))?.title;
  await page.key(ESC);
  await gone("the sheet", SHORTCUTS);
  check("Esc closed only the sheet", (await selectedHighlightRow(page))?.title === selection);
}

export default { steps } satisfies Part;
