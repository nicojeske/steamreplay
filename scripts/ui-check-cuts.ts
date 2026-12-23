// Cutting parts out of a suggestion in the real app: cut twice with C, play across the join, undo
// and redo, step away and back, approve, and compare the clip with the recording.
//
//   (cd src-tauri && cargo build --workspace) && node scripts/ui-check-cuts.ts [--visible]

import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { type Page, RECORDING_ID, check, runDir, sleep, storedRecords, until, withApp } from "./ui-driver.ts";

type Segment = { startS: number; endS: number };
const TITLE = "Second seeded moment";
const CROSSFADE_S = 0.3;
const [CTRL, SHIFT, ESC, ENTER] = ["\uE009", "\uE008", "\uE00C", "\uE007"];

const close = (a: number, b: number, tolerance: number) => Math.abs(a - b) <= tolerance;
const length = (segments: Segment[]) => segments.reduce((sum, s) => sum + s.endS - s.startS, 0);

/** The time the transport shows, in seconds. */
const playhead = async (page: Page) => {
  const text = await page.js<string>(`return document.querySelector(".timecode .mono").textContent`);
  return text.split(":").reduce((t, part) => t * 60 + Number(part), 0);
};

/** Clicks the timeline (which shows the whole minute) at `t` seconds, pausing first; the time it went to. */
async function seek(page: Page, t: number) {
  await page.key("k");
  const at = await page.js<{ x: number; y: number }>(
    `const r = document.querySelector(".timeline canvas").getBoundingClientRect();
     return { x: Math.round(r.left + r.width * arguments[0] / 60), y: Math.round(r.top + r.height - 20) }`,
    t,
  );
  await page.perform({
    type: "pointer",
    id: "mouse",
    actions: [{ type: "pointerMove", ...at }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }],
  });
  await until(`the playhead at ${t} s`, async () => close(await playhead(page), t, 0.1));
  return playhead(page);
}

const combo = (page: Page, ...keys: string[]) =>
  page.perform({
    type: "key",
    id: "keys",
    actions: [...keys.map((value) => ({ type: "keyDown", value })), ...[...keys].reverse().map((value) => ({ type: "keyUp", value }))],
  });

/** How alike the clip at `clipS` and the recording at `recordingS` look, in dB. */
function likeness(clip: string, clipS: number, recordingS: number): number {
  const recording = join(runDir, "gamerecordings/video", RECORDING_ID.split("/")[2], "session.mpd");
  const { stderr } = spawnSync(
    "ffmpeg",
    [
      ..."-hide_banner -nostdin".split(" "),
      ...["-ss", clipS.toFixed(3), "-i", clip, "-ss", recordingS.toFixed(3), "-i", recording],
      ...["-filter_complex", "[0:v]trim=end_frame=1,format=yuv420p[a];[1:v]trim=end_frame=1,format=yuv420p[b];[a][b]psnr", "-an", "-f", "null", "-"],
    ],
    { encoding: "utf8" },
  );
  const average = /average:(\S+)/.exec(stderr)?.[1];
  if (!average) throw new Error(`no psnr: ${stderr}`);
  return average === "inf" ? Infinity : Number(average);
}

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

  const clip = kept.clip ?? "";
  const seconds = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", clip], { encoding: "utf8" }));
  const wanted = length(segments) - 2 * CROSSFADE_S;
  check(`the clip is ${seconds.toFixed(2)} s long, wanted ${wanted.toFixed(2)} s`, close(seconds, wanted, 0.1));
  let start = 0;
  for (const s of segments) {
    // The middle of the segment, away from the crossfades.
    const into = (s.endS - s.startS) / 2;
    // Of the frames around it and those further off, one next to it is the most alike.
    const offsets = [-30, -15, -6, -2, -1, 0, 1, 2, 6, 15, 30];
    const alike = offsets.map((frames) => likeness(clip, start + into, s.startS + into + frames / 30));
    const best = offsets[alike.indexOf(Math.max(...alike))];
    check(`the clip shows ${(s.startS + into).toFixed(2)} s of the recording (${best} frames off, ${Math.max(...alike)} dB)`, Math.abs(best) <= 1);
    start += s.endS - s.startS - CROSSFADE_S;
  }
}

await withApp(cuts);
