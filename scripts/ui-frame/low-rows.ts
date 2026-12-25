// Five Speakers in the smallest window: a word on a track that is scrolled out of sight comes into view when it
// is selected with J, and so does the field that a letter opens on it.

import type { Part } from "../ui-check-frame.ts";
import { type Page, check, until, ESC } from "../ui-driver.ts";
import { clipTracksScroll, clipWords, jobsTabs, reviewEntry, selectedWordInSight, tab, wordFieldText } from "../ui-finders.ts";
import { clip } from "../ui-review.ts";

const SPEAKERS = 5;
const UNSURE = 27;
const WORDS = Array.from({ length: 6 * SPEAKERS }, (_, i) => ({
  text: ["ja", "nein", "genau", "hab", "so"][i % 5],
  start: 0.3 + i * 0.18,
  end: 0.44 + i * 0.18,
  speaker: `speaker_${Math.floor(i / 6)}`,
  logprob: i === UNSURE ? -2 : -0.1,
  ...(i === UNSURE && { unsure: true }),
}));

async function steps(page: Page) {
  await until("the list", async () => (await jobsTabs(page))[1]?.includes("1"), 30_000);
  await page.click(tab("To review"));
  await page.click(reviewEntry("Five", "From others"));
  await until("the tracks", async () => (await clipWords(page)).length === WORDS.length);
  await page.resize(960, 600);
  await until("the tracks to scroll", () => clipTracksScroll(page));

  await page.key("j");
  await until("the unsure word to be selected", async () => (await clipWords(page))[UNSURE].selected);
  check("J scrolls to the lowest Speaker's track", await selectedWordInSight(page));
  await page.key("d");
  await until("the field", async () => (await wordFieldText(page)) === "d");
  check("the field is in sight with its word", await selectedWordInSight(page));
  await page.screenshot("typing in the lowest row");
  await page.key(ESC);
}

const speakers = Array.from({ length: SPEAKERS }, (_, i) => ({ label: `speaker_${i}`, name: null, person_id: null, status: "anonymous" as const, score: null, has_voice: true }));
export default { fireshare: { tags: [], games: [], clips: { c1: { ...clip("Five", "ana", 1), transcript: { language: "de", speakers, words: WORDS } } } }, steps } satisfies Part;
