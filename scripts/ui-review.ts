// What the parts about reviewing share: clips and transcripts for the mock, approving a highlight,
// which uploads it, and editing a clip's words.

import type { Clip, FireshareMock, Speaker, Word } from "./fireshare-mock.ts";
import { type Page, RECORDING_ID, check, until, DELETE, ENTER } from "./ui-driver.ts";
import { clipBar, clipNotice, focusedTitle, highlightRow, recording, recordingIsReady, reviewChip, selectedHighlightRow, seer, shows, tab, transcript, transcriptWord } from "./ui-finders.ts";

export const PUT_CORRECTION = "PUT /api/clips/*/correction";
export const PUT_SPEAKER = "PUT /api/clips/*/speakers/*";

/** The body of a Correction save, as the app sends it. */
export type CorrectionBody = { extends: string | null; revision?: number | null; transcription?: string | null; words: Word[]; persons: Record<string, number | null> };

export const correctionSaves = (fireshare: FireshareMock) => fireshare.requestsTo(PUT_CORRECTION).map((r) => r.body as CorrectionBody);

/** Does `edit` and waits for the save it leads to. */
export async function savedAfter(page: Page, fireshare: FireshareMock, edit: () => Promise<unknown>): Promise<CorrectionBody> {
  const before = correctionSaves(fireshare).length;
  await edit();
  await until("the edit to be saved", () => correctionSaves(fireshare).length > before);
  await seer(page)("Saved", clipBar("Saved"));
  return correctionSaves(fireshare).at(-1)!;
}

export const speaker = (label: string, person: { id: number; name: string } | null): Speaker => ({
  label,
  name: person?.name ?? null,
  person_id: person?.id ?? null,
  status: person ? "confirmed" : "anonymous",
  score: null,
  has_voice: true,
});

/** `text` as words of the Speaker `label`, from `start` on. */
export const line = (text: string, start: number, label: string): Word[] => text.split(" ").map((t, i) => ({ text: t, start: start + i * 0.4, end: start + i * 0.4 + 0.35, speaker: label, logprob: -0.1 }));

export async function removeWord(page: Page, word: string) {
  await page.click(transcriptWord(word));
  await page.key(DELETE);
}

export const noNotice = async (page: Page, when: string) => check(`no save is refused ${when}`, !(await shows(page, clipNotice(""))));

/** Opens the highlights of the seeded recording and approves `titles`. */
export async function approveSeeded(page: Page, ...titles: string[]) {
  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  await page.click(tab("Highlights"));
  for (const title of titles) await approve(page, title);
}

/** Opens the clip `title` by its chip and waits for its transcript with `word`. */
export async function openFromChip(page: Page, title: string, word: string) {
  const see = seer(page);
  await page.click(reviewChip(title));
  await see("the clip", clipBar(title));
  await see(`its transcript with "${word}"`, transcript(word));
}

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
