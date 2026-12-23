// Cutting parts out of a free selection and a kept highlight in the real app, exporting, and
// uploading to `fireshare-mock.ts`: the clips are compared with the recording and the Clip ledger.
//
//   (cd src-tauri && cargo build --workspace) && node scripts/ui-check-export-cuts.ts [--visible]

import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { mockFireshare } from "./fireshare-mock.ts";
import { type Segment, checkClip, close, combo, CTRL, ENTER, ESC, playhead, seek, SHIFT } from "./ui-cutting.ts";
import { type Page, RECORDING_ID, check, dataDir, sleep, storedRecords, until, withApp } from "./ui-driver.ts";

type Logged = { path: string; inS: number; outS: number; segments: Segment[]; fireshareUrl?: string };
const TITLE = "Second seeded moment";

const fireshare = await mockFireshare({ games: [{ id: 7, name: "Deadlock" }], tags: [] });

/** The recording's export log as it is on disk now. */
function ledger(): Logged[] {
  const file = join(dataDir, "exports", `${RECORDING_ID.replaceAll("/", "__")}.exports.json`);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { clips: Logged[] }).clips : [];
}

async function cutAndExport(page: Page) {
  const card = () => page.js<string>(`return document.querySelector(".selection-card").textContent`);
  const says = (text: string) => until(`the Export card to say "${text}"`, async () => (await card()).includes(text));
  const cut = async (from: number, to: number) => {
    const a = await seek(page, from);
    await page.key("c");
    const b = await seek(page, to);
    await page.key("c");
    return [a, b];
  };
  /** Clicks the Exports lane at `t` seconds. */
  const clickLane = async (t: number) => {
    const at = await page.js<{ x: number; y: number }>(
      `const r = document.querySelector(".exports-lane canvas").getBoundingClientRect();
       return { x: Math.round(r.left + r.width * arguments[0] / 60), y: Math.round(r.top + r.height / 2) }`,
      t,
    );
    await page.perform({
      type: "pointer",
      id: "mouse",
      actions: [{ type: "pointerMove", ...at }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }],
    });
  };
  const details = () => page.js<string | null>(`return document.querySelector(".mark-details")?.textContent`);

  await page.click(`//*[@data-id="${RECORDING_ID}"]`);
  await page.click(`//*[@role="tab"][contains(.,"Export")]`);
  // The timeline gets its final height with the lane, and a video that still loads starts at 0.
  await until("the timeline and the video", () =>
    page.js<boolean>(`return !!document.querySelector(".highlights-lane canvas") && document.querySelector("video")?.readyState >= 3 && !document.querySelector(".play-button").disabled`),
  );
  const from = await seek(page, 10);
  await page.key("i");
  await seek(page, 30);
  await page.key("o");
  await says("20.0 s");
  const [a, b] = await cut(14, 17);
  await says("16.7 s · 1 cut");
  const [c, d] = await cut(22, 24);
  await says("14.4 s · 2 cuts");
  console.log("ok  C twice, two times: the card shows the joined length and 2 cuts");
  const to = await seek(page, 28);
  await page.key("o");
  await says("12.4 s · 2 cuts");
  console.log("ok  moving the out point keeps both cuts");
  await page.screenshot("cut twice");
  await combo(page, CTRL, "z");
  await says("1 cut");
  // Not Ctrl+Y: on a German layout the driver's "y" arrives as "z".
  await combo(page, CTRL, SHIFT, "z");
  await says("12.4 s · 2 cuts");
  console.log("ok  Ctrl+Z and Ctrl+Shift+Z take the last cut back and make it again");

  await page.click(`//button[@aria-label="Play the selection"]`);
  let crossed = false;
  for (const end = Date.now() + 8000; Date.now() < end && !crossed; await sleep(30)) {
    const t = await playhead(page);
    if (t > a + 0.15 && t < b - 0.15) throw new Error(`playback is at ${t} s, inside the cut`);
    crossed = t >= b;
  }
  check("“Play the selection” skips the cut", crossed);
  await page.key("k");
  await seek(page, 45);
  await says("2 cuts");

  await page.click(`//button[contains(.,"Export clip")]`);
  const [exported] = await until("the exported clip in the ledger", () => (ledger().length === 1 ? ledger() : null), 30_000);
  const bounds = (s: Segment[]) => s.flatMap(({ startS, endS }) => [startS, endS]);
  check(
    `the ledger has the 3 segments: ${JSON.stringify(exported.segments)}`,
    bounds(exported.segments).length === 6 && bounds(exported.segments).every((t, i) => close(t, [from, a, b, c, d, to][i], 0.02)),
  );
  checkClip(exported.path, exported.segments);
  const length = "12.4 s";
  await until("the job row to show the joined length", () =>
    page.js<boolean>(`return [...document.querySelectorAll(".job-done")].some((e) => e.textContent.includes(arguments[0]))`, length),
  );
  await until("the Exports lane", () => page.js<boolean>(`return !!document.querySelector(".exports-lane canvas")`));
  await page.screenshot("exported");
  await page.key(ESC);
  await says("Press");
  await clickLane(19);
  check(`a click on the lane shows the joined length: ${await until("the details", details)}`, ((await details()) ?? "").includes(length));
  await says("12.4 s · 2 cuts");
  console.log("ok  and selects the clip's segments");
  await page.screenshot("lane details");
  await page.key(ESC);
  await until("the details to close", async () => !(await details()));

  // The same selection again, now with an upload.
  await page.click(`//button[contains(.,"Export & upload")]`);
  await page.click(`//*[@role="dialog"]//button[@type="submit"][not(@disabled)]`);
  const uploaded = await until("the uploaded clip in the ledger", () => ledger().find((e) => e.fireshareUrl), 30_000);
  check("one upload arrived, and its link is in the ledger", fireshare.uploads.length === 1 && uploaded.fireshareUrl === `${fireshare.url}/w/${fireshare.uploads[0].videoId}`);
  check("the uploaded clip has the same segments", JSON.stringify(uploaded.segments) === JSON.stringify(exported.segments));
  await page.screenshot("uploaded");

  // A kept highlight: a cut changes the export only.
  await page.click(`//*[@role="tab"][contains(.,"Highlights")]`);
  await page.click(`//li[contains(@class,"highlight")][contains(.,"${TITLE}")]`);
  await page.key("a");
  await until("the title field", () => page.js<boolean>(`return document.activeElement?.getAttribute("aria-label") === "Highlight title"`));
  for (let i = 0; i < 4 && !storedRecords().some((r) => r.status === "kept"); i++) {
    await page.key(ENTER);
    await sleep(1500);
  }
  const kept = () => storedRecords().find((r) => r.title === TITLE && r.status === "kept");
  const before = await until("the record to be kept with its link", () => (kept()?.fireshareUrl ? kept() : null), 30_000);
  const clipTime = statSync(before.clip ?? "").mtimeMs;
  await page.click(`//li[contains(@class,"highlight")][contains(.,"${TITLE}")]`);
  await page.click(`//*[@role="tab"][contains(.,"Export")]`);
  await says("8.0 s");
  const [e, f] = await cut(20, 22);
  await says("5.7 s · 1 cut");
  await page.click(`//button[contains(.,"Export clip")]`);
  const third = await until("the third clip in the ledger", () => ledger().find((x) => close(x.inS, 18, 0.02)), 30_000);
  check("it has the kept highlight's segments with the cut", bounds(third.segments).every((t, i) => close(t, [18, e, f, 26][i], 0.02)));
  checkClip(third.path, third.segments);
  check("the kept record and its clip are as before", JSON.stringify(kept()) === JSON.stringify(before) && statSync(before.clip ?? "").mtimeMs === clipTime);
  await page.screenshot("kept highlight cut");
}

await withApp(cutAndExport, { fireshare });
