// Cutting parts out of a suggestion in the real app: cut twice with C, play across the join, undo
// and redo, step away and back, approve, and compare the clip with the recording.
//
//   (cd src-tauri && cargo build --workspace) && node scripts/ui-check-cuts.ts [--visible]

import { type Segment, checkClip, close, combo, CTRL, ENTER, ESC, playhead, seek, SHIFT } from "./ui-cutting.ts";
import { type Page, RECORDING_ID, check, sleep, storedRecords, until, withApp } from "./ui-driver.ts";

const TITLE = "Second seeded moment";

async function cuts(page: Page) {
  const row = `//li[contains(@class,"highlight")][contains(.,"${TITLE}")]`;
  const ranges = () =>
    page.js<string>(`return [...document.querySelectorAll("li.highlight")].find((li) => li.textContent.includes(arguments[0])).querySelector(".highlight-head .mono").textContent`, TITLE);
  const segmentCount = async (n: number) => until(`${n} segments in the row`, async () => (await ranges()).split("+").length === n);
  const selected = () => page.js<string>(`return document.querySelector("li.highlight.selected").textContent`);

  await page.click(`//*[@data-id="${RECORDING_ID}"]`);
  await page.click(`//*[@role="tab"][contains(.,"Highlights")]`);
  await page.click(row);
  await until("the suggestion to play", async () => (await playhead(page)) > 18.2);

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
      const t = await playhead(page);
      if (t > a + 0.15 && t < to - 0.15) throw new Error(`playback is at ${t} s, inside the cut`);
      if (last > 0 && last < a + 0.15 && t >= to - 0.15) return;
      if (t < a + 0.15) last = t;
      await sleep(30);
    }
  };
  await until("playback from 2 s before the join", async () => close(await playhead(page), a - 1.8, 0.8));
  await Promise.race([joinPlayed(), sleep(10_000).then(() => Promise.reject(new Error("playback never crossed the join")))]);
  console.log("ok  it plays across the join, skipping the gap");

  // The second cut with the button, from its end to its start.
  const secondTo = await seek(page, 24.5);
  await page.click(`//button[contains(@aria-label,"Cut a part out")]`);
  const secondFrom = await seek(page, 23.5);
  await page.click(`//button[contains(@aria-label,"Cut out from the mark")]`);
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
  const label = await page.js<string>(`return document.querySelector(".selection-readout").textContent`);
  check("Esc cancels the half-made cut and keeps the selection", !label.includes("No selection"));
  await page.key("c");
  await page.key("c");
  const hint = await until("the hint", () => page.js<string | null>(`return document.querySelector(".toast")?.textContent`));
  check(`a cut without length is refused: ${hint}`, hint.includes("Move the playhead"));
  await page.key(ESC);

  await page.key("a");
  await until("the title field", () => page.js<boolean>(`return document.activeElement?.getAttribute("aria-label") === "Highlight title"`));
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
