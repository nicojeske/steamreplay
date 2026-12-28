// The sweep of the M5 spec in the real app: select a suggestion, press A, confirm, and the row and
// the highlights file say `kept`.
//
//   (cd src-tauri && cargo build --workspace) && node scripts/ui-check.ts [--visible]
//
// `--visible` shows it on your display with the pointer and the keys drawn, `--slow` also pauses after each action.

import { existsSync } from "node:fs";
import { type Page, RECORDING_ID, check, storedRecords, until, withApp, ENTER } from "./ui-driver.ts";
import { focusedTitle, highlightRow, highlightRowByTitle, highlightRows, pickerText, recording, tab } from "./ui-finders.ts";

/** The M5 sweep: select a suggestion, press A, confirm, see the row become kept. */
async function sweep(page: Page) {
  const rows = () => highlightRows(page);
  const row = (title: string) => highlightRowByTitle(page, title);
  const selected = async (title: string, how: string) => {
    await until(`"${title}" to be selected`, async () => (await row(title))?.selected);
    console.log(`ok  ${how}`);
  };

  await page.click(recording(RECORDING_ID));
  await page.click(tab("Highlights"));
  await until("the seeded rows", async () => (await rows()).length === 2);
  check("both suggestions are pending", (await rows()).every((r) => r.status === "pending"));

  await page.click(highlightRow("Second seeded moment"));
  await selected("Second seeded moment", "a click selects the row");
  await page.key("p");
  await selected("First seeded moment", "P selects the previous suggestion");
  await page.key("n");
  await selected("Second seeded moment", "N selects the next suggestion");
  await page.screenshot("selected");

  await page.key("a");
  const focused = await until("the title field to take the focus", () => focusedTitle(page));
  check("A opens the picker with Claude's title", focused === "Second seeded moment");
  const picker = await pickerText(page);
  check("without Fireshare it has only the title and the buttons", picker?.replace(/\s+/g, " ").trim() === "Enter: approve Cancel Approve");
  await page.screenshot("picker");

  await page.key(ENTER);
  await until("the row to become kept", async () => (await row("Second seeded moment"))?.status === "kept", 30_000);
  await page.screenshot("kept");
  console.log("ok  Enter keeps it: the row says kept");
  check("the other row is still pending", (await row("First seeded moment"))?.status === "pending");

  const kept = storedRecords().find((r) => r.title === "Second seeded moment");
  check("the highlights file says kept", kept?.status === "kept");
  check("its clip exists", kept?.clip !== undefined && existsSync(kept.clip));
}

await withApp(sweep);
