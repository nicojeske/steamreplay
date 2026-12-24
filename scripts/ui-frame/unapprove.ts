// Un-approving a kept highlight: Undo brings back its row and its clip's file as they were, and without
// Undo the clip is gone with the message.

import { existsSync, readdirSync, readFileSync, statSync, utimesSync } from "node:fs";
import { join } from "node:path";
import type { Part } from "../ui-check-frame.ts";
import { type Page, RECORDING_ID, check, dataDir, sleep, storedRecords, until, ENTER } from "../ui-driver.ts";
import {
  focusedTitle,
  goner,
  highlightRow,
  highlightRowByTitle,
  personChip,
  recording,
  recordingIsReady,
  rowButton,
  seer,
  selectedHighlightRow,
  toast,
  toastButton,
} from "../ui-finders.ts";

const TITLE = "First seeded moment";
const UN_APPROVED = `Un-approved “${TITLE}”`;

async function steps(page: Page) {
  const see = seer(page);
  const stored = () => storedRecords().find((r) => r.title === TITLE);
  const statusIs = (status: string) => until(`the row to be ${status}`, async () => (await highlightRowByTitle(page, TITLE))?.status === status);
  const setAside = () => {
    const dir = join(dataDir, "highlights", "clips", "set-aside");
    return existsSync(dir) ? readdirSync(dir).length : 0;
  };
  const unapprove = async () => {
    await page.click(rowButton(TITLE, "Un-approve"));
    await see("the message", toast(UN_APPROVED));
    await sleep(300); // It slides in, and can't be clicked meanwhile.
  };

  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  await page.click(highlightRow(TITLE));
  await until("the row to be selected", async () => (await selectedHighlightRow(page))?.title === TITLE);
  await page.key("a");
  await until("the picker", () => focusedTitle(page));
  await see("the people", personChip("Ana"));
  await page.key(ENTER);
  await page.key("1");
  await see("the person to be ticked", personChip("Ana", true));
  await page.key(ENTER);
  await until("the link", () => stored()?.fireshareUrl, 30_000);
  // Approving went on to the other suggestion.
  await page.click(highlightRow(TITLE));
  await statusIs("kept");

  const kept = stored();
  const clip = kept?.clip;
  if (!clip) throw new Error("the kept highlight has no clip");
  check("it is kept with its person", kept.people.join() === "Ana");
  const bytes = readFileSync(clip);
  utimesSync(clip, 1_000_000, 1_000_000);

  await unapprove();
  await page.screenshot("un-approved");
  check("un-approved, the record names no clip and its file is out of the way", stored()?.status === "ignored" && !stored()?.clip && !existsSync(clip) && setAside() === 1);
  await page.click(toastButton(UN_APPROVED, "Undo"));
  await statusIs("kept");
  check("Undo puts the record back with its people, link and clip", JSON.stringify(sorted(stored())) === JSON.stringify(sorted(kept)));
  check("the clip's file is the same, with its time stamp", readFileSync(clip).equals(bytes) && statSync(clip).mtimeMs === 1_000_000_000 && setAside() === 0);

  await unapprove();
  await goner(page)("the message", toast(UN_APPROVED));
  await until("the clip to be deleted", () => setAside() === 0);
  check("without Undo the clip is gone with the message", stored()?.status === "ignored" && !existsSync(clip));
}

/** The fields by name: the file keeps them in the order they were set. */
const sorted = (record: object | undefined) => Object.entries(record ?? {}).sort(([a], [b]) => a.localeCompare(b));

export default { fireshare: { tags: [{ id: 1, name: "Ana", color: null }], games: [] }, steps } satisfies Part;
