// Panels that are empty, on their way or failed: no recordings, none picked, a recording and a list that
// can't be read, and highlights used while the audio is analysed and after that was cancelled.

import { mkdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import type { Part } from "../ui-check-frame.ts";
import { type Page, RECORDING_ID, check, runDir, sleep, until } from "../ui-driver.ts";
import {
  analysisButton,
  analysisText,
  button,
  highlightRow,
  highlightsText,
  libraryText,
  noRecordingText,
  openRecordingText,
  panelSize,
  railIcon,
  recording,
  recordingIsReady,
  retryIn,
  selectedHighlightRow,
  selectionTimes,
  shows,
  toastTexts,
  trackPoint,
  tracks,
} from "../ui-finders.ts";

const recordings = join(runDir, "gamerecordings");

type Rule = { fail?: string; holdMs?: number };

/** From now on, these commands of the app fail or are held back (Tauri sends them with `fetch`). */
const commands = (page: Page, rules: Record<string, Rule>) =>
  page.js(
    `window.commandRules = arguments[0];
     if (window.commandsHeld) return;
     window.commandsHeld = true;
     const send = window.fetch;
     window.fetch = async (url, ...rest) => {
       const rule = window.commandRules[String(url).split("/").pop()];
       if (rule?.holdMs) await new Promise((r) => setTimeout(r, rule.holdMs));
       if (rule?.fail) return new Response(JSON.stringify({ kind: "io", message: rule.fail }), { headers: { "Tauri-Response": "error", "Content-Type": "application/json" } });
       return send(url, ...rest);
     };`,
    rules,
  );

async function steps(page: Page) {
  const says = (what: string, read: (page: Page) => Promise<string | null>, saying: string) => until(what, async () => (await read(page))?.includes(saying), 30_000);
  const refresh = button("Refresh the recordings");
  const noToast = async (what: string) => check(`${what} doesn't toast`, (await toastTexts(page)).length === 0);

  await says("nothing to be picked", noRecordingText, "Pick a recording");
  check("without a recording the right rail is gone, Library and Jobs stay", !(await shows(page, railIcon("Info"))) && (await panelSize(page, "Library")) !== null && (await panelSize(page, "Jobs")) !== null);
  await page.screenshot("none picked");

  renameSync(recordings, `${recordings}-away`);
  mkdirSync(recordings);
  await page.click(refresh);
  await says("no recordings", noRecordingText, "No recordings found");
  const empty = (await noRecordingText(page)) ?? "";
  check("it lists the checked folders and offers to choose one", empty.includes("Checked these Steam folders") && empty.includes(recordings) && empty.includes("Choose recordings folder…"));
  check("the Library says so too", (await libraryText(page)).includes("No recordings"));
  await page.screenshot("no recordings");
  renameSync(`${recordings}-away`, recordings);
  await page.click(refresh);
  await says("the recordings again", noRecordingText, "Pick a recording");

  await commands(page, { list_sessions: { fail: "The drive is gone" } });
  await page.click(refresh);
  await until("the toast", async () => (await toastTexts(page)).join().includes("The drive is gone"));
  check("a failed Refresh keeps the list", await shows(page, recording(RECORDING_ID)));
  await sleep(300); // It slides in, and can't be clicked meanwhile.
  await page.click(button("Dismiss"));
  await until("the toast to go", async () => (await toastTexts(page)).length === 0);

  await commands(page, { get_session: { fail: "The folder is gone" } });
  await page.click(recording(RECORDING_ID));
  await says("why it can't be opened", noRecordingText, "The folder is gone");
  check("the top bar names it all the same", (await openRecordingText(page))?.endsWith("1:00") === true);
  await noToast("a recording that fails to open");

  await commands(page, { analyze_audio: { holdMs: 60_000 }, get_highlights: { fail: "The file is broken" } });
  await page.click(retryIn("Recording"));
  await says("why there are no highlights", highlightsText, "The file is broken");
  await commands(page, { analyze_audio: { holdMs: 60_000 } });
  await page.click(retryIn("Highlights and Moments"));
  await until("the highlights on their track", async () => (await tracks(page))[0]?.count === "2");
  await noToast("a file of highlights that can't be read");

  await says("the analysis in the Moments track", analysisText, "Analysing audio…");
  await page.click(highlightRow("First seeded moment"));
  await until("the row to be selected", async () => (await selectedHighlightRow(page))?.title.includes("First"));
  const at = await trackPoint(page, "Highlights", 22);
  await page.perform({ type: "pointer", id: "mouse", actions: [{ type: "pointerMove", ...at }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }] });
  await until("the block's row to be selected", async () => (await selectedHighlightRow(page))?.title.includes("Second"));
  await page.key("k");
  check("while the audio is analysed, a highlight's block selects it and its range", (await selectionTimes(page)).join() === "0:18.0,0:26.0");
  await page.screenshot("analysing");

  await page.click(analysisButton("Cancel"));
  await says("the analysis to be cancelled", analysisText, "Analysis cancelled");
  await page.key("p");
  await until("P to select the other one", async () => (await selectedHighlightRow(page))?.title.includes("First"));
  await page.key("k");
  check("after Cancel the highlights still work, and the click left the selection alone", (await selectionTimes(page)).join() === "0:05.0,0:12.0");
  await page.screenshot("cancelled");

  await commands(page, { analyze_audio: { fail: "No audio chunk" } });
  await page.click(analysisButton("Analyse again"));
  await says("why the analysis failed", analysisText, "Analysis failed: No audio chunk");
  await noToast("a failed analysis");
  await commands(page, {});
  await page.click(analysisButton("Analyse again"));
  await until("the waveform", () => recordingIsReady(page), 30_000);
  check("Analyse again brings the waveform", (await analysisText(page)) === "");
}

export default { steps } satisfies Part;
