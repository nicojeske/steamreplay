// Cutting parts out of a free selection and a kept highlight in the real app, exporting, and
// uploading to `fireshare-mock.ts`: the clips are compared with the recording and the Clip ledger.
// Then a Shift+drag over a cut suggestion, which must leave the suggestion alone.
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
  /** Shift+drags on the timeline (which shows the whole minute) from `from` to `to` s; the times of the selection. */
  const shiftDrag = async (from: number, to: number) => {
    await page.key("k");
    const at = (t: number) =>
      page.js<{ x: number; y: number }>(
        `const r = document.querySelector(".timeline canvas").getBoundingClientRect();
         return { x: Math.round(r.left + r.width * arguments[0] / 60), y: Math.round(r.top + r.height - 20) }`,
        t,
      );
    const shift = (type: "keyDown" | "keyUp") => page.perform({ type: "key", id: "keys", actions: [{ type, value: SHIFT }] });
    const [start, end] = [await at(from), await at(to)];
    await shift("keyDown");
    await page.perform({
      type: "pointer",
      id: "mouse",
      actions: [{ type: "pointerMove", ...start }, { type: "pointerDown", button: 0 }, { type: "pointerMove", ...end }, { type: "pointerUp", button: 0 }],
    });
    await shift("keyUp");
    return page.js<number[]>(
      `return [...document.querySelectorAll(".selection-readout .mono")].map((e) => e.textContent.split(":").reduce((t, part) => t * 60 + Number(part), 0))`,
    );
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

  // The same selection again, now with an upload: the file that is there is uploaded.
  await page.click(`//button[contains(.,"Export & upload")]`);
  const sent = await until("the range in the dialog", () => page.js<string | null>(`return document.querySelector(".upload-range")?.textContent`));
  check(`the dialog shows the range it sends: ${sent}`, sent.includes(`${length} · 2 cuts`));
  const submit = await page.js<string>(`return document.querySelector('[role="dialog"] button[type="submit"]').textContent`);
  check(`and offers to upload, not to export again: ${submit}`, submit === "Upload");
  await page.click(`//*[@role="dialog"]//button[@type="submit"][not(@disabled)]`);
  const uploaded = await until("the uploaded clip in the ledger", () => ledger().find((e) => e.fireshareUrl), 30_000);
  check("one upload arrived, and its link is in the ledger", fireshare.uploads.length === 1 && uploaded.fireshareUrl === `${fireshare.url}/w/${fireshare.uploads[0].videoId}`);
  check("it is the clip exported before, with no second export", ledger().length === 1 && uploaded.path === exported.path);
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
  // Most of it is in the highlight's clip, so the app asks first.
  await page.click(`//*[@role="dialog"]//button[contains(.,"Export anyway")]`);
  console.log("ok  exporting an already clipped selection asks first");
  const third = await until("the second clip in the ledger", () => ledger().find((x) => close(x.inS, 18, 0.02)), 30_000);
  check("it has the kept highlight's segments with the cut", bounds(third.segments).every((t, i) => close(t, [18, e, f, 26][i], 0.02)));
  checkClip(third.path, third.segments);
  check("the kept record and its clip are as before", JSON.stringify(kept()) === JSON.stringify(before) && statSync(before.clip ?? "").mtimeMs === clipTime);
  await page.screenshot("kept highlight cut");

  // A suggestion cut in two, then a Shift+drag over it: the new selection is its own.
  const ranges = () => page.js<string>(`return document.querySelector("li.highlight.selected .highlight-head .mono").textContent`);
  await page.click(`//*[@role="tab"][contains(.,"Highlights")]`);
  await page.click(`//li[contains(@class,"highlight")][contains(.,"First seeded moment")]`);
  await until("the suggestion to play", async () => (await playhead(page)) > 5.2);
  await cut(7, 8);
  await until("2 segments in the row", async () => (await ranges()).split("+").length === 2);
  const cutUp = await ranges();
  const [g, h] = await shiftDrag(3, 15);
  await page.click(`//*[@role="tab"][contains(.,"Export")]`);
  const free = `${(h - g).toFixed(1)} s`;
  await says(free);
  check("a Shift+drag over a cut suggestion selects without its gaps", !(await card()).includes("cut"));

  // Undo has nothing to take back on the new selection, nor after Esc.
  await combo(page, CTRL, "z");
  await sleep(500);
  check("Ctrl+Z leaves the free selection", (await card()).includes(free) && !(await card()).includes("cut"));
  await page.key(ESC);
  await says("Press");
  await combo(page, CTRL, "z");
  await sleep(500);
  check("and selects nothing after Esc", (await card()).includes("Press"));
  await page.click(`//*[@role="tab"][contains(.,"Highlights")]`);
  check("the suggestion keeps its cut", (await ranges()) === cutUp);

  // An out point inside a cut: the transport and the card read the range that is exported.
  await shiftDrag(30, 50);
  const [i] = await cut(40, 45);
  await seek(page, 42);
  await page.key("o");
  await page.click(`//*[@role="tab"][contains(.,"Export")]`);
  const outer = await page.js<string>(`return [...document.querySelectorAll(".selection-readout .mono")].map((e) => e.textContent).join(" → ")`);
  const big = await page.js<string>(`return document.querySelector(".selection-big").textContent`);
  check(`the transport and the card read ${outer}`, outer === big && outer.endsWith(`0:${i.toFixed(1)}`));
  await page.screenshot("free selection");
}

await withApp(cutAndExport, { fireshare });
