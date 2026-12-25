// The clip editor in the window: the clip bar, what is marked and named meanwhile, a clip without a
// transcript that fills itself, a clip whose file is gone, and the way back to the recording.

import { rmSync } from "node:fs";
import { type FireshareMock, sampleTranscript } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, RECORDING_ID, check, storedRecords, until, ENTER, ESC } from "../ui-driver.ts";
import {
  activeTabs,
  clipBar,
  clipBarButton,
  clipBarText,
  clipMessage,
  clipVideoShows,
  divider,
  focusedTitle,
  highlightRow,
  jobsTabs,
  markedText,
  menuItem,
  openRecordingText,
  openReviewEntry,
  panelSize,
  railIcon,
  recording,
  recordingIsMarked,
  recordingIsReady,
  reviewChip,
  reviewEntry,
  selectedHighlightRow,
  shows,
  tab,
  transcript,
  seer,
} from "../ui-finders.ts";

const [FIRST, SECOND] = ["First seeded moment", "Second seeded moment"];

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  const clip = (title: string) => {
    const id = fireshare.uploads.find((u) => u.title === title)?.videoId;
    const found = id && fireshare.clips.get(id);
    if (!found) throw new Error(`"${title}" is not on the mock`);
    return found;
  };
  const approve = async (title: string) => {
    await page.click(highlightRow(title));
    await until(`"${title}" to be selected`, async () => (await selectedHighlightRow(page))?.title.includes(title));
    await page.key("a");
    await until("the picker", () => focusedTitle(page));
    await page.key(ENTER);
    await page.key(ENTER);
    await see(`"${title}" to await its review`, highlightRow(title, "Awaiting review"));
  };

  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  await page.click(tab("Highlights"));
  await approve(FIRST);
  await approve(SECOND);

  // Fireshare transcribes the clip again, which the app hasn't heard of yet.
  Object.assign(clip(FIRST), { scribe: "running", transcript: null, reviewState: null });
  check("the Jobs panel starts on Jobs", (await jobsTabs(page))[0].startsWith("[Jobs"));
  await page.click(reviewChip(FIRST));
  await see("Transcribing…", transcript("Transcribing…"));
  await until("To review", async () => (await jobsTabs(page))[1].startsWith("[To review"));
  console.log("ok  a clip without a transcript says so, and opening it switches to To review");
  await until("the list to be read again, without this clip", async () => (await clipBarText(page)).includes("1 left to review"));
  const bar = await clipBarText(page);
  check(`the bar names the clip and its recording: ${bar}`, bar.includes(FIRST) && /Clip · .+, .+ · 1 left to review/.test(bar));
  check("without an unsure count and Mark reviewed", !bar.includes("unsure") && !(await shows(page, clipBarButton("Mark reviewed"))));
  check("the top bar names no recording and the Library marks none", (await openRecordingText(page)) === null && !(await recordingIsMarked(page)));
  await page.key("r");
  await see("R to say why it marks nothing", clipMessage("still transcribing"));
  await page.screenshot("transcribing");

  Object.assign(clip(FIRST), { scribe: "failed" });
  await page.click(tab("Jobs"));
  await page.click(tab("To review"));
  await see("Transcription failed", transcript("Transcription failed"));
  Object.assign(clip(FIRST), { scribe: "done", transcript: sampleTranscript(), reviewState: "awaiting_review" });
  await page.click(tab("Jobs"));
  await page.click(tab("To review"));
  await see("the transcript to come by itself", transcript("knap"));
  await see("the clip marked in To review", openReviewEntry(FIRST));
  await see("the unsure count", clipBar("1 unsure"));
  const [text, player] = [await panelSize(page, "Transcript"), await panelSize(page, "Player")];
  const share = (text?.width ?? 0) / ((text?.width ?? 0) + (player?.width ?? 0) + 6);
  check(`the transcript has 46 % of the width: ${share.toFixed(3)}`, Math.abs(share - 0.46) < 0.005);
  await page.drag(divider("Resize the transcript"), -80, 0);
  await until("a wider transcript", async () => (await panelSize(page, "Transcript"))?.width === (text?.width ?? 0) + 80);
  check("dragging the divider marks no text", (await markedText(page)) === "");
  await page.screenshot("clip");
  check("R marked nothing before", clip(FIRST).reviewState === "awaiting_review");

  await page.click(clipBarButton("Mark reviewed"));
  await until("the clip to be reviewed", () => clip(FIRST).reviewState === "reviewed");
  await page.click(clipBarButton("More for this clip"));
  await see("Open in Fireshare in the menu", menuItem("Open in Fireshare", true));
  await see("Revert to Scribe, without a correction", menuItem("Revert to Scribe", false));
  await page.click(menuItem("Unmark reviewed", true));
  await until("the clip to be open again", () => clip(FIRST).reviewState === "awaiting_review");
  await page.key("r");
  await page.click(clipBarButton("Next clip"));
  await see("the next clip", clipBar(SECOND));
  await see("it marked in To review", openReviewEntry(SECOND));
  console.log("ok  Mark reviewed turns into Next clip, which opens the next one");

  // An element that is only taken off the page keeps its decoder, one more per visit to a clip.
  await until("the clip's video", () => page.js<boolean>(`window.left = document.querySelector("video"); return (window.left?.readyState ?? 0) > 0`));
  await page.click(clipBarButton("Recording"));
  await until("the recording again", async () => (await openRecordingText(page)) !== null);
  check("the clip's video is emptied once it is left", await page.js<boolean>(`return !window.left.isConnected && !window.left.hasAttribute("src") && window.left.readyState === 0`));
  check("the Library marks it again", await recordingIsMarked(page));

  const file = storedRecords().find((r) => r.title === SECOND)?.clip;
  if (!file) throw new Error("the second highlight has no clip");
  rmSync(file);
  await page.click(railIcon("Jobs", true));
  await until("Jobs to be hidden", async () => (await panelSize(page, "Jobs")) === null);
  await page.click(tab("Highlights"));
  await page.click(reviewChip(SECOND));
  await until("its video from Fireshare", () => clipVideoShows(page), 30_000);
  await see("its transcript", transcript("knap"));
  check("the hidden Jobs panel stays hidden", (await panelSize(page, "Jobs")) === null);
  await page.screenshot("file gone");
  await page.key("r");
  await until("the clip without a file to be reviewed", () => clip(SECOND).reviewState === "reviewed");
  await see("nothing left", clipBarButton("All reviewed"));
  await page.key(ESC);
  await until("the recording after Esc", () => recordingIsReady(page));

  await page.click(tab("Moments"));
  await page.click(railIcon("Jobs", false));
  Object.assign(clip(SECOND), { reviewState: "awaiting_review" });
  Object.assign(clip(FIRST), { reviewState: "awaiting_review" });
  await page.click(tab("Jobs"));
  await page.click(tab("To review"));
  await page.click(reviewEntry(FIRST));
  await see("the clip", clipBar(FIRST));
  await page.key(ESC);
  await until("the recording", () => recordingIsReady(page));
  check("the way back keeps Moments", (await activeTabs(page))[0] === "Moments");
}

export default { fireshare: { tags: [], games: [] }, steps } satisfies Part;
