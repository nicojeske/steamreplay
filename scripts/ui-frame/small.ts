// A small window: what steps aside so that the video keeps its room, Library and Jobs floating over the
// rest, Export folded by the window, the clip editor, and everything back in a larger window.

import type { Part } from "../ui-check-frame.ts";
import { combo, CTRL, ENTER, ESC } from "../ui-cutting.ts";
import { type Page, RECORDING_ID, check, until } from "../ui-driver.ts";
import {
  button,
  clipBar,
  clipTracksScroll,
  cutOffControls,
  dialog,
  focusedTitle,
  highlightRow,
  middleOf,
  panelBox,
  panelSize,
  railIcon,
  recording,
  recordingIsReady,
  reviewChip,
  selectedHighlightRow,
  selectionTimes,
  shows,
  speakerSuggestionTexts,
  tab,
  transcript,
  videoBox,
} from "../ui-finders.ts";

const [FIRST, SECOND] = ["First seeded moment", "Second seeded moment"];
const RIGHT = "Highlights and Moments";
const LOWER = "Export and Info";
/** The height of a panel that shows only its title line. */
const FOLDED = 30;
const [BAR, STATUS] = [36, 25];

async function steps(page: Page) {
  const shown = (panel: string) => until(`the panel ${panel}`, () => panelSize(page, panel));
  const hidden = (panel: string) => until(`the panel ${panel} to go`, async () => (await panelSize(page, panel)) === null);
  const lit = (icon: string, on = true) => until(`the icon ${icon} to be ${on ? "lit" : "dark"}`, () => shows(page, railIcon(icon, on)));
  const select = async (title: string) => {
    await page.click(highlightRow(title));
    await until(`"${title}" to be selected`, async () => (await selectedHighlightRow(page))?.title.includes(title));
  };
  const clickAt = ({ x, y }: { x: number; y: number }) =>
    page.perform({ type: "pointer", id: "mouse", actions: [{ type: "pointerMove", x, y }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }] });
  const layout = async () => JSON.stringify(await Promise.all(["Library", "Jobs", "Player", "Timeline", RIGHT, LOWER].map((name) => panelSize(page, name))));
  const nothingCutOff = async (where: string) => {
    const cut = await cutOffControls(page);
    check(`no control is cut off ${where}${cut.length > 0 ? `: ${cut.join(", ")}` : ""}`, cut.length === 0);
  };

  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  const large = await layout();
  await select(FIRST);

  await page.resize(700, 400, { width: 960, height: 600 });
  await hidden("Library");
  await hidden("Jobs");
  await lit("Library", false);
  console.log("ok  the window gets no smaller than 960×600, where Library and Jobs step aside");
  const [middle, right, lower, timeline] = [await shown("Player"), await shown(RIGHT), await shown(LOWER), await shown("Timeline")];
  check(`the middle keeps 570, the right column 300: ${middle.width}, ${right.width}`, middle.width === 570 && right.width === 300);
  check(`Export is folded and the timeline 230 high: ${lower.height}, ${timeline.height}`, lower.height === FOLDED && timeline.height === 230);
  await nothingCutOff("with a selection");
  await page.screenshot("960x600");

  await page.click(railIcon("Library"));
  await lit("Library");
  const box = await panelBox(page, "Library");
  check(`the Library floats beside the rail, 300 wide over the full height: ${JSON.stringify(box)}`, box.width === 300 && box.left === 42 && box.top === BAR && box.fromBottom === STATUS);
  await page.screenshot("Library floating");
  await page.click(railIcon("Jobs"));
  await shown("Jobs");
  await hidden("Library");
  await page.click(railIcon("Jobs"));
  await hidden("Jobs");
  await combo(page, CTRL, "b");
  await shown("Library");
  await combo(page, CTRL, ",");
  await until("the settings", () => shows(page, dialog("Settings")));
  await clickAt(await middleOf(page, dialog("Settings")));
  await page.key(ESC);
  await until("the settings to go", async () => !(await shows(page, dialog("Settings"))));
  check("Esc closes the dialog, not the Library below it", (await panelSize(page, "Library")) !== null);
  await page.key(ESC);
  await hidden("Library");
  check("the next one the Library, not the selection", (await selectionTimes(page)).length === 2);
  await combo(page, CTRL, "b");
  await page.click(button("Close Library"));
  await hidden("Library");
  await combo(page, CTRL, "b");
  await page.click(tab("Moments"));
  await hidden("Library");
  await page.click(tab("Highlights"));
  await combo(page, CTRL, "b");
  await page.click(recording(RECORDING_ID));
  await hidden("Library");
  console.log("ok  its icon, ×, a click beside it and picking a recording close it");

  await page.key("?");
  await until("the shortcuts sheet", () => shows(page, dialog("Keyboard shortcuts")));
  const video = await videoBox(page);
  // Clear of where the Library floats.
  const beside = { x: Math.round(video.left + video.width - 10), y: Math.round(video.top + 10) };
  await clickAt(beside);
  await combo(page, CTRL, "b");
  await shown("Library");
  await clickAt(beside);
  await hidden("Library");
  check("the shortcuts sheet stays beside the app", await shows(page, dialog("Keyboard shortcuts")));
  await combo(page, CTRL, "b");
  await shown("Library");
  await page.key(ESC);
  await until("the sheet to go", async () => !(await shows(page, dialog("Keyboard shortcuts"))));
  check("Esc closes the sheet first", (await panelSize(page, "Library")) !== null);
  await page.key(ESC);
  await hidden("Library");

  await select(SECOND);
  check("a new selection leaves Export folded", (await shown(LOWER)).height === FOLDED);
  await page.click(railIcon("Info"));
  await until("Info to unfold", async () => (await panelSize(page, LOWER))?.height === 296);
  await nothingCutOff("with Info open");
  await page.click(button("Fold the panel"));
  await page.click(button("Unfold the panel"));
  await page.click(tab("Export"));
  await nothingCutOff("with Export open");
  await page.screenshot("Export unfolded");
  await combo(page, CTRL, "b");
  await shown("Library");

  await page.resize(1440, 900);
  await until("everything back at its size", async () => (await layout()) === large);
  console.log("ok  a larger window has everything back");
  await page.resize(1100, 680);
  await hidden("Library");
  const at1100 = [await shown("Player"), await shown(RIGHT), await shown(LOWER)];
  check(`1100×680: Export is folded again, the right column has its width: ${JSON.stringify(at1100)}`, at1100[0].width === 666 && at1100[1].width === 344 && at1100[2].height === FOLDED);
  await nothingCutOff("at 1100×680");
  await page.screenshot("1100x680");

  await page.key("a");
  await until("the picker", () => focusedTitle(page));
  await page.key(ENTER);
  await page.key(ENTER);
  await until("the clip to await its review", () => shows(page, highlightRow(SECOND, "Awaiting review")), 30_000);
  await page.click(reviewChip(SECOND));
  await until("the transcript", () => shows(page, transcript("knap")), 30_000);
  check(`the clip's video keeps 300: ${(await videoBox(page)).height}`, (await videoBox(page)).height === 300);
  const [wide] = await speakerSuggestionTexts(page);
  await nothingCutOff("in the clip editor at 1100×680");
  await page.screenshot("clip 1100x680");
  await page.resize(960, 600);
  await until("tracks 190 high", async () => (await panelSize(page, "Speaker tracks"))?.height === 190);
  check("they scroll", await clipTracksScroll(page));
  const [narrow] = await speakerSuggestionTexts(page);
  check(`a suggestion loses its percentage: "${wide}", "${narrow}"`, /\d%$/.test(wide) && !narrow.includes("%"));
  await nothingCutOff("in the clip editor at 960×600");
  await page.screenshot("clip 960x600");

  await page.click(railIcon("Jobs"));
  await shown("Jobs");
  await page.key(ESC);
  await hidden("Jobs");
  check("Esc leaves the clip open", await shows(page, clipBar(SECOND)));
}

export default { fireshare: { tags: [], games: [], persons: [{ id: 1, name: "Ana" }, { id: 2, name: "Ben" }] }, steps } satisfies Part;
