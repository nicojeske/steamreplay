// Refresh while the open recording plays, after footage was added to it or deleted from its start: it goes
// on playing at the same footage. Paused, it stays there. For Nightcap's recordings and Steam's alike.

import { rmSync } from "node:fs";
import { basename, join } from "node:path";
import type { Part } from "../ui-check-frame.ts";
import { clickTimeline, close } from "../ui-cutting.ts";
import { type Page, check, runDir, sleep, until } from "../ui-driver.ts";
import { button, lengthText, playheadSeconds, recording, recordingIsReady, videoStandsStill } from "../ui-finders.ts";
import { type NightcapRecording, makeNightcap } from "../ui-nightcap.ts";

/** What goes and what comes, in seconds: 2 chunks of 3 s. */
const STEP_S = 6;

async function tryOn(page: Page, what: string, nightcap: NightcapRecording) {
  const id = `custom/bg/${basename(nightcap.dir)}`;
  let length = 90;
  const refresh = async (by: number) => {
    length += by;
    const shown = `${Math.floor(length / 60)}:${String(length % 60).padStart(2, "0")}`;
    await page.click(button("Refresh the recordings"));
    await until(`${what}: ${shown}`, async () => (await lengthText(page)).includes(shown), 60_000);
    await until("its timeline and video", () => recordingIsReady(page), 60_000);
  };

  await page.click(recording(id));
  await until("the recording", () => recordingIsReady(page), 60_000);

  // `moved`: how far the footage moves, `by`: how much longer the recording gets.
  for (const { after, moved, by, change } of [
    { after: "added footage", moved: 0, by: STEP_S, change: () => nightcap.append(2) },
    { after: "a trim", moved: -STEP_S, by: -STEP_S, change: () => nightcap.trim(2) },
  ]) {
    await clickTimeline(page, 40, length);
    await until("the video there", async () => (await videoStandsStill(page)) && close(await playheadSeconds(page), 40, 1));
    await page.key(" ");
    await until("it to play", async () => (await playheadSeconds(page)) > 41, 30_000);
    const before = await playheadSeconds(page);
    change();
    await refresh(by);
    await sleep(1500);
    const at = await playheadSeconds(page);
    check(`${what}, ${after} while playing: ${before} s is now ${at} s`, at > before + moved - 0.5 && at < before + moved + 15);
    await sleep(1500);
    check(`${what}, ${after}: and it plays on, at ${await playheadSeconds(page)} s`, (await playheadSeconds(page)) > at + 1);
    await page.key("k");
    await until("the video to stop", () => videoStandsStill(page));
  }

  await clickTimeline(page, 40, length);
  await until("the video there", async () => (await videoStandsStill(page)) && close(await playheadSeconds(page), 40, 1));
  nightcap.trim(2);
  await refresh(-STEP_S);
  await sleep(1500);
  const at = await playheadSeconds(page);
  check(`${what}, a trim while paused: 40 s is now ${at} s, and it stays`, close(at, 40 - STEP_S, 1) && (await videoStandsStill(page)));
}

async function steps(page: Page) {
  const root = join(runDir, "gamerecordings");
  const nightcap = makeNightcap(root, { appid: 10, start: "2026-12-26T18:00:00Z", chunks: 30 });
  // Steam's: the same layout, without Nightcap's file.
  const steam = makeNightcap(root, { appid: 20, start: "2026-12-26T19:00:00Z", chunks: 30 });
  rmSync(join(steam.dir, "nightcap.json"));
  await page.click(button("Refresh the recordings"));
  await tryOn(page, "Nightcap", nightcap);
  await tryOn(page, "Steam", steam);
}

export default { steps } satisfies Part;
