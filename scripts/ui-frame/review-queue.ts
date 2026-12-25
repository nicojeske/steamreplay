// To review with everyone's clips: the two groups with their rows and order, Next clip through both,
// and a list that can't be read.

import type { Clip, FireshareMock } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, check, until } from "../ui-driver.ts";
import { clipBar, clipBarButton, jobsTabs, jobsText, openReviewEntry, reviewEntry, reviewGroups, shows, tab, transcript, seer, goner } from "../ui-finders.ts";

const day = (n: number) => new Date(Date.UTC(2026, 11, n));
const clip = (title: string, uploader: string, since: number, more: Partial<Clip> = {}): Partial<Clip> => ({ title, uploader, heldAt: day(since), duration: 6, game: "Portal", ...more });
const corrected = { meta: { id: "c0", revision: 1, created_at: day(5).toISOString(), saved_by: { username: "ana" }, saved_at: day(5).toISOString() }, transcript: { language: "de", speakers: [], words: [] } };

const QUEUE = "GET /api/clips/awaiting-review";
const OTHERS = "From others";

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  const gone = goner(page);
  const count = (n: number) => until(`${n} clips to review`, async () => (await jobsTabs(page))[1]?.replace(/[[\]]/g, "") === `To review ${n}`, 30_000);

  await count(5);
  await page.click(tab("To review"));
  await see("the list", reviewEntry("Mine, old"));
  const groups = JSON.stringify(await reviewGroups(page));
  check(
    `my clips, then the others', each longest waiting first: ${groups}`,
    groups === JSON.stringify([["My clips", ["Mine, old 1:15 ui-check", "Mine, new 0:06 ui-check · Portal"]], [OTHERS, ["Tim's, oldest 0:06 tim · Portal", "Ana's 0:06 ana · Portal edited", "Untitled clip 0:06 Portal"]]]),
  );
  await page.screenshot("groups");

  await page.click(reviewEntry("Mine, new"));
  await see("my clip from another PC, which names no Uploader", clipBar("Clip · 5 left to review"));
  await see("its transcript", transcript("knap"));
  await page.key("r");
  await count(4);
  await gone("the reviewed clip to leave the list", reviewEntry("Mine, new"));
  await page.click(clipBarButton("Next clip"));
  await see("Next clip to go on with the others' clips", openReviewEntry("Tim's, oldest", OTHERS));
  await see("whose Uploader the bar names", clipBar("Clip by tim · 4 left to review"));

  // Someone else has reviewed Ana's clip meanwhile.
  Object.assign(fireshare.clips.get("a4") ?? {}, { reviewState: "reviewed" });
  await see("the transcript", transcript("knap"));
  await page.key("r");
  await count(2);
  await page.click(clipBarButton("Next clip"));
  await see("the clip after the one that is gone", openReviewEntry("Untitled clip", OTHERS));
  await see("its transcript", transcript("knap"));
  await page.key("r");
  await count(1);
  await page.click(clipBarButton("Next clip"));
  await see("the top of the list after its end", openReviewEntry("Mine, old"));

  const down = fireshare.answer(QUEUE, { status: 500, body: "<h1>Bad day</h1>" });
  await page.click(tab("Jobs"));
  await page.click(tab("To review"));
  await until("the error", async () => (await jobsText(page)).includes("Clips to review could not be read"));
  check("the earlier list stays", await shows(page, reviewEntry("Mine, old")));
  await page.screenshot("not read");
  down();
  await page.click(`//section[@aria-label="Jobs"]//button[normalize-space(.)="Retry"]`);
  await until("the error to go", async () => !(await jobsText(page)).includes("could not be read"));
  check("Retry reads the list again", await shows(page, reviewEntry("Mine, old")));
}

export default {
  fireshare: {
    clips: {
      a1: clip("Mine, new", "ui-check", 9),
      a2: clip("Tim's, oldest", "tim", 1),
      a3: clip("Mine, old", "ui-check", 2, { game: null, duration: 75.4 }),
      a4: clip("Ana's", "ana", 3, { correction: corrected }),
      a5: { ...clip("", "", 4), title: null, uploader: null },
      a6: clip("Reviewed", "tim", 1, { reviewState: "reviewed" }),
      a7: clip("From before the review gate", "tim", 1, { reviewState: null }),
      a8: clip("Private", "tim", 1, { editable: false }),
    },
  },
  steps,
} satisfies Part;
