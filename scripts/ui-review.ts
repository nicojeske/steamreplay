// What the parts about reviewing share: clips for the mock, and approving a highlight, which uploads it.

import type { Clip } from "./fireshare-mock.ts";
import { type Page, until, ENTER } from "./ui-driver.ts";
import { focusedTitle, highlightRow, selectedHighlightRow, seer } from "./ui-finders.ts";

/** A day the mock has had a clip since; a later one waits for less long. */
export const day = (n: number) => new Date(Date.UTC(2026, 11, n));

export const clip = (title: string, uploader: string, since: number, more: Partial<Clip> = {}): Partial<Clip> => ({ title, uploader, heldAt: day(since), duration: 6, game: "Portal", ...more });

/** Approves the highlight `title` of the open Highlights tab, with Fireshare connected. */
export async function approve(page: Page, title: string) {
  await page.click(highlightRow(title));
  await until(`"${title}" to be selected`, async () => (await selectedHighlightRow(page))?.title.includes(title));
  await page.key("a");
  await until("the picker", () => focusedTitle(page));
  await page.key(ENTER);
  await page.key(ENTER);
  await seer(page)(`"${title}" to await its review`, highlightRow(title, "Awaiting review"));
}
