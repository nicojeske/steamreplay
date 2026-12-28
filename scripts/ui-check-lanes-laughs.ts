// The laughs in the Track lanes: Mic and Voice are pink in the same stretches as the Moments row, Game and
// Other stay grey, and the pink there is only paint. Loud moments colouring no lane is in `ui-check-lanes-scale`.
//
//   (cd src-tauri && cargo build --workspace) && node scripts/ui-check-lanes-laughs.ts [--visible]

import { existsSync } from "node:fs";
import { join } from "node:path";
import { close } from "./ui-cutting.ts";
import { type Page, check, root as repo, sleep, until, withApp } from "./ui-driver.ts";
import { button, laneWidth, mouser, moveTo, onTrackBesideWave, pinkColumns, press, recording, rulerTimes, shows, statusText, trackPoint } from "./ui-finders.ts";
import { cancelMix, idOf, lanesAreRead, lanesProfile, nightcapRoot, open, slowDecodes } from "./ui-lanes.ts";
import { type NightcapRecording, laugh, makeNightcap } from "./ui-nightcap.ts";

let made: NightcapRecording;

/** A steady tone, so that Game and Other have a waveform to be pink on, if they were. */
const tone = { lavfi: "aevalsrc='0.1*sin(2*PI*300*t)':s=48000" };

function seed(): NodeJS.ProcessEnv {
  const sounds = { game: tone, mic: laugh(10), voice: laugh(35), other: tone };
  made = makeNightcap(nightcapRoot, { appid: 10, game: "Laughing", start: "2026-12-26T18:00:00Z", chunks: 20, sounds });
  return lanesProfile({ laughs: true });
}

/** Whether a lane has its pink in the pixel columns where the Moments row has. */
async function pinkAs(page: Page, name: string) {
  const [row, lane] = [await pinkColumns(page, "Moments"), await pinkColumns(page, name)];
  return row.length > 0 && row.join() === lane.join() && row.length;
}

async function steps(page: Page) {
  const pointer = mouser(page);
  await until("the recording", () => shows(page, recording(idOf(made))), 30_000);
  await open(page, idOf(made));
  await until("the laughs to be found", async () => !(await statusText(page)).includes("Finding laughs"), 120_000);
  await lanesAreRead(page);

  const columns = await until("the pink of the laughs", async () => (await pinkColumns(page, "Moments")).length > 0 && pinkColumns(page, "Moments"));
  for (const name of ["Mic", "Voice"]) {
    const same = await until(`the pink of ${name}`, () => pinkAs(page, name));
    check(`${name} is pink where the Moments row is (${same} px)`, true);
  }
  for (const name of ["Game", "Other"]) check(`${name} stays grey`, (await pinkColumns(page, name)).length === 0);
  check("no rank numbers or tooltips on the lanes", (await onTrackBesideWave(page, "Mic")) === 0 && (await onTrackBesideWave(page, "Voice")) === 0);
  await page.screenshot("laughs");

  // The middle of the first pink stretch, s: all 60 are in sight.
  const width = await laneWidth(page);
  let last = 0;
  while (columns[last + 1] === columns[last] + 1) last++;
  const at = (((columns[0] + columns[last]) / 2) * 60) / width;
  await pointer(moveTo(await trackPoint(page, "Mic", at)), ...press(), ...press());
  await sleep(500);
  const times = await rulerTimes(page);
  check("a double-click on a pink stretch of a lane doesn't zoom", close(times[0], 0, 0.1));

  // In the Moments row it selects the moment and zooms to it.
  await pointer(moveTo(await trackPoint(page, "Moments", at)), ...press(), ...press());
  await until("the zoom to the moment", async () => (await rulerTimes(page))[0] > 0);
  for (const name of ["Mic", "Voice"]) await until(`the pink of ${name}, zoomed`, () => pinkAs(page, name));
  console.log("ok  zoomed to the selected moment, the lanes still agree with the Moments row");
  await page.screenshot("selected");

  // Trimmed, and the Mix's new analysis is cancelled: the moments stay those of before, at their new place.
  await page.click(button("Show the whole recording"));
  const whole = await until("the whole recording's pink", async () => {
    const pink = await pinkColumns(page, "Mic");
    return close(pink[0], columns[0], 1) && pink;
  });
  slowDecodes(true);
  made.trim(2);
  made.append(1); // Something to decode, so that there is time to cancel.
  await page.click(button("Refresh the recordings"));
  await cancelMix(page);
  await sleep(500);
  const moved = whole[0] - (6 * width) / 60;
  for (const name of ["Mic", "Voice"]) {
    const first = (await pinkColumns(page, name))[0];
    check(`trimmed by 6 s and not analysed again, the pink of ${name} is at its new place: ${first} px, ${Math.round(moved)} expected`, close(first, moved, 2));
  }
  await page.screenshot("trimmed, cancelled");
  slowDecodes(false);
}

// Without the laughter model no laughs are found at all.
if (existsSync(join(repo, "src-tauri/resources/models/mn10_as.onnx"))) await withApp(steps, { seed });
else console.log("--  skipped: the laughter model is missing (run `pnpm fetch-model`)");
