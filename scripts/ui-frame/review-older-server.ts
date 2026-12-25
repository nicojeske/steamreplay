// To review with a Fireshare that doesn't let a token read its queue: this PC's uploads, as before.

import { rmSync } from "node:fs";
import type { FireshareMock } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, RECORDING_ID, check, storedRecords, until, ENTER, ESC } from "../ui-driver.ts";
import { clipBar, clipBarButton, focusedTitle, highlightRow, jobsTabs, recording, recordingIsReady, reviewEntry, reviewEntryTitled, reviewGroups, selectedHighlightRow, tab, transcript, watchInFireshare, seer, goner } from "../ui-finders.ts";

const [FIRST, SECOND] = ["First seeded moment", "Second seeded moment"];
const GROUP = "Awaiting review";

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  const gone = goner(page);
  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  await page.click(tab("Highlights"));
  for (const title of [FIRST, SECOND]) {
    await page.click(highlightRow(title));
    await until(`"${title}" to be selected`, async () => (await selectedHighlightRow(page))?.title.includes(title));
    await page.key("a");
    await until("the picker", () => focusedTitle(page));
    await page.key(ENTER);
    await page.key(ENTER);
    await see(`"${title}" to await its review`, highlightRow(title, "Awaiting review"));
  }

  await page.click(tab("To review"));
  await see("the uploads", reviewEntry(SECOND, GROUP));
  const groups = JSON.stringify(await reviewGroups(page));
  check(`only this PC's uploads, in one group: ${groups}`, groups === JSON.stringify([[GROUP, [FIRST, SECOND]]]));
  check("both count", (await jobsTabs(page))[1] === "[To review 2]");
  await page.screenshot("older server");
  await page.click(reviewEntry(FIRST, GROUP));
  await see("the clip", transcript("knap"));
  await page.key("r");
  await gone("the reviewed clip to leave the list", reviewEntry(FIRST, GROUP));
  await page.click(clipBarButton("Next clip"));
  await see("the next clip", clipBar(SECOND));
  await page.key(ESC);
  await gone("it to close", clipBar(SECOND));
  const file = storedRecords().find((r) => r.title === SECOND)?.clip;
  if (!file) throw new Error("the second highlight has no clip");
  rmSync(file);
  await page.click(reviewEntry(SECOND, GROUP));
  await see("what to do with a clip whose file is gone", watchInFireshare);
  await page.click(tab("Jobs"));
  await page.click(tab("To review"));
  await see("its row saying so", reviewEntryTitled(SECOND, "The file is gone or its drive is not connected", GROUP));
  await page.screenshot("file gone");
  check("the review states were read", fireshare.requestsTo("POST /api/clips/review-states").length > 0);
  check("no video was asked for", fireshare.requestsTo("GET /api/clips/*/review-video").length === 0);
  check("no clip was reported as open", fireshare.requests.every((r) => !r.path.endsWith("/reviewing")));
  check("the queue was never asked for", fireshare.requestsTo("GET /api/clips/awaiting-review").length === 0);
}

export default { fireshare: { tags: [], games: [], tokenQueue: false, clips: { a2: { title: "Tim's", uploader: "tim" } } }, steps } satisfies Part;
