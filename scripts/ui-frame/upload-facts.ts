// What an upload says that nobody typed in: when the clip was recorded, and why a highlight or a
// running gag was picked. For a highlight, a gag video and an export from the recent ones.

import { readFileSync, writeFileSync } from "node:fs";
import type { FireshareMock } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, ENTER, RECORDING_ID, check, highlightsFile, until } from "../ui-driver.ts";
import {
  dialogButton,
  dialogSubmit,
  exportClipButton,
  finishedJobTexts,
  focusedTitle,
  gagButton,
  gagHeader,
  highlightRow,
  highlightRowByTitle,
  jobButton,
  recording,
  recordingIsReady,
  rowButton,
  seer,
  selectedHighlightRow,
  tab,
} from "../ui-finders.ts";

const [FIRST, SECOND] = ["First seeded moment", "Second seeded moment"];
const GAG = "The hat";
const [QUOTE, GAG_REASON] = ["Who took my hat?", "The hat is gone again."];
/** What the exported second suggestion is called without a name. */
const RANGE = "0:18–0:26";

/** Gives the first suggestion a quote and groups both in a gag. Written to the file, as they are closer together than a gather run may group. */
function addQuoteAndGag() {
  const file = highlightsFile();
  const stored = JSON.parse(readFileSync(file, "utf8")) as { records: { id: string; quote?: string }[] };
  stored.records[0].quote = QUOTE;
  const gag = { id: "g1", title: GAG, reason: GAG_REASON, members: stored.records.map((r) => r.id), model: "ui-check", createdAt: "2026-12-24T12:00:00Z" };
  writeFileSync(file, JSON.stringify({ ...stored, gags: [gag], gagsMade: 1 }));
}

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  const keep = async (title: string) => {
    await page.click(highlightRow(title));
    await until(`${title} to be selected`, async () => (await selectedHighlightRow(page))?.title === title);
    await page.key("a");
    await until("the picker", () => focusedTitle(page));
    // Past the title, then past the people.
    await page.key(ENTER);
    await page.key(ENTER);
    await until(`${title} to be kept`, async () => (await highlightRowByTitle(page, title))?.status === "kept", 30_000);
  };
  /** Waits for upload number `n` and compares what it says; the recording started at 21:01:20 UTC. */
  const says = async (what: string, n: number, want: { recordedAt: string; kind: string | null; reason: string | null; quote: string | null }) => {
    const { recordedAt, kind, reason, quote } = await until(`the upload of ${what}`, () => fireshare.uploads[n - 1], 30_000);
    const got = JSON.stringify({ recordedAt, kind, reason, quote });
    check(`${what} says ${got}`, got === JSON.stringify(want));
  };

  addQuoteAndGag();
  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  await keep(FIRST);
  await keep(SECOND);
  await page.click(highlightRow(FIRST));
  await page.click(rowButton(FIRST, "Upload"));
  await says("a highlight", 1, { recordedAt: "2026-10-15T21:01:25.000+00:00", kind: "funny", reason: "Seeded by ui-check", quote: QUOTE });

  await page.click(gagHeader(GAG));
  await page.click(gagButton(GAG, "Make video"));
  await see("the gag's Upload", gagButton(GAG, "Upload"));
  await page.click(gagButton(GAG, "Upload"));
  await says("a gag video", 2, { recordedAt: "2026-10-15T21:01:25.000+00:00", kind: null, reason: GAG_REASON, quote: null });

  // Of the same footage as a highlight, but nobody says why.
  await page.click(highlightRow(SECOND));
  await page.click(tab("Export"));
  await page.click(exportClipButton);
  await page.click(dialogButton("Export anyway"));
  await until("the finished export", async () => (await finishedJobTexts(page)).some((job) => job.includes(RANGE)), 30_000);
  // After a restart it is one of the recent exports, and no recording is open.
  await page.js(`localStorage.setItem("ui.v2", JSON.stringify({ ...JSON.parse(localStorage.getItem("ui.v2")), lastSessionId: null }))`);
  await page.reload();
  await see("the export among the recent ones", jobButton(RANGE, "Upload to Fireshare"));
  await page.click(jobButton(RANGE, "Upload to Fireshare"));
  await see("the upload dialog", dialogSubmit);
  await page.screenshot("upload dialog");
  await page.click(dialogSubmit);
  await says("a recent export", 3, { recordedAt: "2026-10-15T21:01:38.000+00:00", kind: null, reason: null, quote: null });
}

export default { fireshare: { tags: [], games: [] }, steps } satisfies Part;
