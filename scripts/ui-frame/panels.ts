// Rails, columns and dividers: hide and show panels, resize them, and find them as they were after a reload.

import type { Part } from "../ui-check-frame.ts";
import { combo, CTRL, ESC } from "../ui-cutting.ts";
import { type Page, RECORDING_ID, check, until } from "../ui-driver.ts";
import {
  activeTabs,
  button,
  divider,
  focusedTitle,
  highlightRow,
  openRecordingText,
  panelSize,
  railIcon,
  recording,
  recordingIsReady,
  selectedHighlightRow,
  shows,
  tab,
} from "../ui-finders.ts";

const RIGHT = "Highlights and Moments";
const LOWER = "Export and Info";

async function steps(page: Page) {
  const shown = (panel: string) => until(`the panel ${panel}`, () => panelSize(page, panel));
  const hidden = (panel: string) => until(`the panel ${panel} to go`, async () => (await panelSize(page, panel)) === null);
  const lit = (icon: string, on = true) => until(`the icon ${icon} to be ${on ? "lit" : "dark"}`, () => shows(page, railIcon(icon, on)));
  const tabs = async (...names: string[]) => until(`the tabs ${names.join(" and ")}`, async () => (await activeTabs(page)).join() === names.join());
  const selected = (title: string) => until(`"${title}" to be selected`, async () => (await selectedHighlightRow(page))?.title.includes(title));

  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  const open = await openRecordingText(page);
  check(`the top bar names the recording with date and length: ${open?.replaceAll("\n", " ")}`, /\S.*\n.*\d.*\n1:00$/.test(open ?? ""));
  check("the default sizes", (await shown("Library")).width === 264 && (await shown(RIGHT)).width === 344 && (await shown(LOWER)).height === 296 && (await shown("Timeline")).height === 315);
  await tabs("Highlights", "Export");
  await page.screenshot("frame");

  await lit("Library");
  await page.click(railIcon("Library"));
  await hidden("Library");
  await combo(page, CTRL, "b");
  await shown("Library");
  await combo(page, CTRL, "b");
  await hidden("Library");
  await lit("Library", false);
  console.log("ok  the icon and Ctrl+B hide and show the Library");

  await page.click(railIcon("Info"));
  await tabs("Highlights", "Info");
  await page.click(railIcon("Moments"));
  await tabs("Moments", "Info");
  await page.click(railIcon("Moments"));
  await hidden(RIGHT);
  await hidden(LOWER);
  await page.screenshot("sides closed");
  await page.click(railIcon("Highlights"));
  await tabs("Highlights", "Info");
  console.log("ok  an icon opens its panel, a lit one closes the right column");

  await page.click(button("Fold the panel"));
  await lit("Info", false);
  await page.click(tab("Export"));
  await tabs("Highlights", "Export");
  console.log("ok  a tab unfolds the folded panel");

  await page.click(highlightRow("Second seeded moment"));
  await selected("Second seeded moment");
  await page.key("p");
  await selected("First seeded moment");
  await page.key("n");
  await selected("Second seeded moment");
  await page.key("a");
  await until("the picker", () => focusedTitle(page));
  await tabs("Highlights", "Export");
  await page.key(ESC);
  console.log("ok  N, P and A work on the suggestions with Export open");

  await page.click(railIcon("Export"));
  await hidden(RIGHT);
  await page.key("p");
  await page.key("a");
  check("with the column closed, P steps and A opens it with the picker", (await until("the picker", () => focusedTitle(page))) === "First seeded moment");
  await page.key(ESC);

  await page.click(button("Clear the selection"));
  await page.click(railIcon("Highlights"));
  await hidden(LOWER);
  await combo(page, CTRL, "e");
  await tabs("Highlights", "Export");
  console.log("ok  Ctrl+E without a selection opens the closed column on Export");

  await page.drag(divider("Resize the right column"), -40, 0);
  await page.drag(divider("Resize Export"), 0, 50);
  await page.drag(divider("Resize the timeline"), 0, 30);
  const resized = { right: (await shown(RIGHT)).width, lower: (await shown(LOWER)).height, timeline: (await shown("Timeline")).height };
  check(`the dividers resize: ${JSON.stringify(resized)}`, resized.right === 384 && resized.lower === 246 && resized.timeline === 285);
  await page.click(railIcon("Info"));

  await page.reload();
  await until("the recording after a reload", () => recordingIsReady(page).catch(() => false), 30_000);
  check("the Library is still hidden", (await panelSize(page, "Library")) === null);
  check(
    "the sizes are as they were",
    (await shown(RIGHT)).width === resized.right && (await shown(LOWER)).height === resized.lower && (await shown("Timeline")).height === resized.timeline,
  );
  await tabs("Highlights", "Info");

  await page.click(button("Fold the panel"));
  await page.reload();
  await until("the recording after a reload", () => recordingIsReady(page).catch(() => false), 30_000);
  check("the fold is still there", await shows(page, button("Unfold the panel")));
  await page.screenshot("folded after a reload");
}

export default { steps } satisfies Part;
