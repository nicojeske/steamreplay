// The glow behind the panels: it comes with a recording's picture, follows the theme, and stays while a clip is open.

import type { Part } from "../ui-check-frame.ts";
import { ENTER } from "../ui-cutting.ts";
import { type Page, RECORDING_ID, check, until } from "../ui-driver.ts";
import { button, clipBar, focusedTitle, glow, highlightRow, recording, recordingIsReady, reviewChip, selectedHighlightRow, shows, tab, themeButton } from "../ui-finders.ts";

const TITLE = "First seeded moment";

async function steps(page: Page) {
  await until("the library", () => shows(page, recording(RECORDING_ID)));
  check("without a recording the ground is plain", (await glow(page)) === null);
  await page.click(recording(RECORDING_ID));
  const dark = await until("the glow", () => glow(page));
  await until("the recording", () => recordingIsReady(page));

  await page.click(button("Settings"));
  await page.click(themeButton("Light"));
  const light = await until("another glow in light", async () => ((await glow(page)) === dark ? null : glow(page)));
  await page.screenshot("light");
  await page.click(themeButton("Dark"));
  await until("the glow of dark again", async () => (await glow(page)) === dark);
  await page.click(button("Close"));
  check("the glow follows the theme", light !== dark);

  await page.click(tab("Highlights"));
  await page.click(highlightRow(TITLE));
  await until("the suggestion to be selected", async () => (await selectedHighlightRow(page))?.title.includes(TITLE));
  await page.key("a");
  await until("the picker", () => focusedTitle(page));
  await page.key(ENTER);
  await page.key(ENTER);
  await until("the clip to await its review", () => shows(page, highlightRow(TITLE, "Awaiting review")), 30_000);
  await page.click(reviewChip(TITLE));
  await until("the clip", () => shows(page, clipBar(TITLE)));
  check("a clip keeps the glow of the recording", (await glow(page)) === dark);
  await page.screenshot("clip");
}

export default { fireshare: { tags: [], games: [] }, steps } satisfies Part;
