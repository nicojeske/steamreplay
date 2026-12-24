// Cutting parts out of a suggestion in the real app: cut twice with C, play across the join, undo
// and redo, step away and back, approve, and compare the clip with the recording.
//
//   (cd src-tauri && cargo build --workspace) && node scripts/ui-check-cuts.ts [--visible]

import { type Segment, checkClip, close, combo, CTRL, ENTER, ESC, seek, SHIFT } from "./ui-cutting.ts";
import { type Page, RECORDING_ID, check, sleep, storedRecords, until, withApp } from "./ui-driver.ts";
import {
  cutEndButton,
  cutStartButton,
  focusedTitle,
  highlightRow,
  highlightRowByTitle,
  playheadSeconds,
  recording,
  selectedHighlightRow,
  selectionText,
  tab,
  toastTexts,
} from "./ui-finders.ts";

const TITLE = "Second seeded moment";

async function cuts(page: Page) {
  const ranges = async () => (await highlightRowByTitle(page, TITLE))?.times ?? "";
  const segmentCount = async (n: number) => until(`${n} segments in the row`, async () => (await ranges()).split("+").length === n);
  const selected = async () => (await selectedHighlightRow(page))?.title ?? "";

  // The row can be clicked before the preview is open, which takes seconds on a loaded machine. Held
  // back here (Tauri sends its commands with `fetch`), so that it happens on every run.
  await page.js(`const send = window.fetch;
    window.fetch = async (url, ...rest) => {
      if (String(url).includes("get_preview_info")) await new Promise((r) => setTimeout(r, 3000));
      return send(url, ...rest);
    };`);
  await page.click(recording(RECORDING_ID));
  await page.click(tab("Highlights"));
  await page.click(highlightRow(TITLE));
  check("the preview is still opening at the click", (await page.js<string>(`return document.body.textContent`)).includes("Preparing preview"));
  await until("the suggestion to play", async () => (await playheadSeconds(page)) > 18.2);

  const a = await seek(page, 20);
  await page.key("c");
  const to = await seek(page, 21.5);
  await page.screenshot("half-made cut");
  await page.key("c");
  await segmentCount(2);
  console.log(`ok  C twice cuts ${a}–${to} s out`);
  const joinPlayed = async () => {
    let last = 0;
    // The playhead never shows a time inside the cut, and comes out behind it.
    for (;;) {
      const t = await playheadSeconds(page);
      if (t > a + 0.15 && t < to - 0.15) throw new Error(`playback is at ${t} s, inside the cut`);
      if (last > 0 && last < a + 0.15 && t >= to - 0.15) return;
      if (t < a + 0.15) last = t;
      await sleep(30);
    }
  };
  await until("playback from 2 s before the join", async () => close(await playheadSeconds(page), a - 1.8, 0.8));
  await Promise.race([joinPlayed(), sleep(10_000).then(() => Promise.reject(new Error("playback never crossed the join")))]);
  console.log("ok  it plays across the join, skipping the gap");

  // The second cut with the button, from its end to its start.
  const secondTo = await seek(page, 24.5);
  await page.click(cutStartButton);
  const secondFrom = await seek(page, 23.5);
  await page.click(cutEndButton);
  await segmentCount(3);
  console.log(`ok  the button cuts ${secondFrom}–${secondTo} s out`);
  await page.screenshot("cut twice");

  await combo(page, CTRL, "z");
  await segmentCount(2);
  await combo(page, CTRL, SHIFT, "z");
  await segmentCount(3);
  console.log("ok  Ctrl+Z and Ctrl+Shift+Z take the cut back and make it again");

  await page.key("p");
  await until("the other suggestion", async () => (await selected()).includes("First seeded moment"));
  await page.key("n");
  await until("the cut suggestion again", async () => (await selected()).includes(TITLE));
  await segmentCount(3);
  console.log("ok  the cuts are still there after P and N");

  await seek(page, 22);
  await page.key("c");
  await page.key(ESC);
  const label = await selectionText(page);
  check("Esc cancels the half-made cut and keeps the selection", !label.includes("No selection"));
  await page.key("c");
  await page.key("c");
  const hint = await until("the hint", async () => (await toastTexts(page))[0]);
  check(`a cut without length is refused: ${hint}`, hint.includes("Move the playhead"));
  await page.key(ESC);

  await page.key("a");
  await until("the title field", () => focusedTitle(page));
  await page.key(ENTER);
  const kept = await until("the record to be kept", () => storedRecords().find((r) => r.title === TITLE && r.status === "kept"), 30_000);
  const { segments } = kept as unknown as { segments: Segment[] };
  const want = [18, a, to, secondFrom, secondTo, 26];
  check(
    `the file has the 3 segments: ${JSON.stringify(segments)}`,
    segments.length === 3 && segments.flatMap((s) => [s.startS, s.endS]).every((t, i) => close(t, want[i], 0.02)),
  );
  await page.screenshot("kept");

  checkClip(kept.clip ?? "", segments);
}

await withApp(cuts);
