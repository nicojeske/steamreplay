// The Highlights list: the tab a recording opens on, what a row shows unselected and selected, and
// the message once every suggestion is ignored.

import type { Part } from "../ui-check-frame.ts";
import { type Page, RECORDING_ID, check, until } from "../ui-driver.ts";
import {
  activeTabs,
  highlightRow,
  highlightRows,
  highlightsText,
  recording,
  recordingIsReady,
  rowButton,
  selectedHighlightRow,
  showIgnoredButton,
  shows,
} from "../ui-finders.ts";

const [FIRST, SECOND] = ["First seeded moment", "Second seeded moment"];

async function steps(page: Page) {
  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  check("a recording with suggestions opens on Highlights", (await activeTabs(page))[0] === "Highlights");
  await until("the rows", async () => (await highlightRows(page)).length === 2);

  await page.click(highlightRow(FIRST));
  await until("the first row to be selected", async () => (await selectedHighlightRow(page))?.title === FIRST);
  check("the selected row has its buttons", (await shows(page, rowButton(FIRST, "Approve"))) && (await shows(page, rowButton(FIRST, "Ignore"))));
  check("the other row has none", !(await shows(page, rowButton(SECOND, ""))));

  await page.key("x");
  await until("the second row to be selected", async () => (await selectedHighlightRow(page))?.title === SECOND);
  await page.key("x");
  await until("the message", async () => (await highlightsText(page)).includes("All 2 are ignored"));
  await page.screenshot("all ignored");
  await page.click(showIgnoredButton);
  await until("the ignored rows", async () => (await highlightRows(page)).filter((r) => r.status === "ignored").length === 2);
  console.log("ok  with everything ignored the list says so, and Show brings the rows back");
}

export default { steps } satisfies Part;
