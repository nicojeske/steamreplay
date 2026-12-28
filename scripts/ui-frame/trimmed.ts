// The oldest footage of the open recording is deleted, as Steam and Nightcap do to make room: after Refresh
// its suggestions, the selection and a trim made before stand on the same footage, and a clip has that
// footage's sound. A suggestion whose footage is all gone says so. Starts from a highlights file of an older version.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Part } from "../ui-check-frame.ts";
import { close, seek, type Segment } from "../ui-cutting.ts";
import { type Page, bin, check, combo, CTRL, dataDir, highlightsFile, profile, runDir, storedRecords, until } from "../ui-driver.ts";
import {
  button,
  cutOffControls,
  highlightRow,
  highlightRowByTitle,
  panelSize,
  pickerButton,
  playheadSeconds,
  recording,
  recordingIsReady,
  rowButton,
  seconds,
  selectedHighlightRow,
  selectionText,
  selectionTimes,
  toast,
  toastTexts,
  shows,
  trackBlocks,
  trackPoint,
} from "../ui-finders.ts";
import { makeNightcap, trackLevels } from "../ui-nightcap.ts";

/** Before the trim, and what goes: 5 chunks of 3 s. */
const LENGTH_S = 75;
const GONE_S = 15;
/** The chunks before the first one were trimmed long ago. */
const OFFSET_S = 300;

const KEPT = "The mic speaks here";
const HALF = "Half of it goes";
const GONE = "All of it goes";

type Stored = { version: number; records: { segments: Segment[] }[] };

async function steps(page: Page) {
  // Only the Mic sounds, and only from 30 to 36 s.
  const mic = { lavfi: "aevalsrc=exprs='if(between(t,30,36),0.125*sin(2*PI*2200*t),0)':s=48000" };
  const nightcap = makeNightcap(join(runDir, "gamerecordings"), {
    firstChunk: OFFSET_S / 3 + 1,
    chunks: LENGTH_S / 3,
    sounds: { game: "silence", mic, voice: "silence", other: "silence" },
  });
  const id = `custom/bg/${basename(nightcap.dir)}`;
  const suggestion = (startS: number, endS: number, title: string) => ({ startS, endS, kind: "funny", title, reason: "Seeded", rank: 4 });
  execFileSync(bin("steamreplay-cli"), ["highlights", "suggest", "--recording", id, "--model", "ui-check"], {
    input: JSON.stringify([suggestion(30, 38, KEPT), suggestion(10, 20, HALF), suggestion(2, 8, GONE)]),
    env: { ...process.env, ...profile },
  });
  // As an older version wrote it: seconds from the first footage there is.
  const stored = () => JSON.parse(readFileSync(highlightsFile(id), "utf8")) as Stored;
  const old = stored();
  old.version = 2;
  for (const s of old.records.flatMap((r) => r.segments)) [s.startS, s.endS] = [s.startS - OFFSET_S, s.endS - OFFSET_S];
  writeFileSync(highlightsFile(id), JSON.stringify(old));

  const times = async (title: string) => (await highlightRowByTitle(page, title))?.times;
  const selected = (from: number, to: number) =>
    until(`the selection ${from}–${to}`, async () => {
      const [inS, outS] = (await selectionTimes(page)).map(seconds);
      return close(inS, from, 0.2) && close(outS, to, 0.2);
    });

  const refresh = () => page.click(button("Refresh the recordings"));
  await refresh();
  await page.click(recording(id));
  await until("the recording", () => recordingIsReady(page), 60_000);
  await until("its suggestions", async () => (await times(KEPT)) === "0:30–0:38");
  check("the older file is converted, and shows the times it had", stored().version === 3 && stored().records[0].segments[0].startS === OFFSET_S + 30);

  await page.click(highlightRow(KEPT));
  await selected(30, 38);
  await page.key("k");
  const at = await trackPoint(page, "Markers", 32, LENGTH_S);
  await page.perform({
    type: "pointer",
    id: "mouse",
    actions: [{ type: "pointerMove", ...at }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }],
  });
  await until("the playhead at 32 s", async () => close(await playheadSeconds(page), 32, 0.2));
  await page.key("i");
  await selected(32, 38);
  await page.screenshot("before the trim");

  nightcap.trim(GONE_S / 3);
  await refresh();
  await until("the suggestion 15 s earlier", async () => (await times(KEPT)) === "0:17–0:23");
  await selected(32 - GONE_S, 38 - GONE_S);
  await until("the recording again", () => recordingIsReady(page), 60_000);
  check("the playhead stays on its footage", close(await playheadSeconds(page), 32 - GONE_S, 0.3));
  const row = await selectedHighlightRow(page);
  check("the trim made before is still there, on the selected row", row?.title === KEPT && row.changed);
  check("one that is half gone has what is left", (await times(HALF)) === "0:00–0:05");
  check("one that is all gone says so", (await times(GONE)) === "trimmed");
  const blocks = (await trackBlocks(page, "Highlights")).map((b) => b.title);
  check(`the timeline has the two that are left: ${blocks.join(", ")}`, blocks.length === 2 && !blocks.includes(GONE));
  await page.screenshot("after the trim");

  await combo(page, CTRL, "z");
  await selected(30 - GONE_S, 38 - GONE_S);
  console.log("ok  Ctrl+Z still takes back a trim made before");
  await seek(page, 40);

  await page.click(highlightRow(GONE));
  await until("the hint", async () => (await toastTexts(page)).some((t) => t.includes("no longer in the recording")));
  check(`nothing is selected or played for it: ${await selectionText(page)}`, (await selectionTimes(page)).length === 0 && close(await playheadSeconds(page), 40, 0.2));
  await page.click(rowButton(GONE, "Approve"));
  check("it can't be approved", !(await shows(page, pickerButton("Approve"))));
  await page.resize(960, 600);
  await until("the narrowest right column", async () => (await panelSize(page, "Highlights and Moments"))?.width === 300);
  const cut = await cutOffControls(page);
  check(`no control is cut off at 300 px${cut.length > 0 ? `: ${cut.join(", ")}` : ""}`, cut.length === 0);
  await page.screenshot("trimmed at 300 px");

  await page.click(highlightRow(KEPT));
  await selected(15, 23);
  await page.click(rowButton(KEPT, "Approve"));
  await page.click(pickerButton("Approve"));
  await until("it to be kept", () => storedRecords(id).find((r) => r.title === KEPT)?.status === "kept", 60_000);
  const clip = storedRecords(id).find((r) => r.title === KEPT)?.clip;
  const { mic: level } = trackLevels(join(dataDir, "highlights", "clips", basename(clip!)));
  check(`its clip has the Mic's tone (${level.toFixed(0)} dB)`, level > -30);
  const range = stored().records[0].segments[0];
  check("on disk it counts from the recording's start", close(range.startS, OFFSET_S + 30, 0.01) && close(range.endS, OFFSET_S + 38, 0.01));
  await until("the toast", () => shows(page, toast("Approved")));
}

export default { steps } satisfies Part;
