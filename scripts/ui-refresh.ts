// Refresh while the open recording plays, after footage was added to it or deleted from its start: it goes on
// playing at the same footage. Paused, it stays there.

import { basename } from "node:path";
import { clickTimeline, close } from "./ui-cutting.ts";
import { type Page, check, sleep, until } from "./ui-driver.ts";
import { button, lengthText, playheadSeconds, recording, recordingIsReady, videoStandsStill } from "./ui-finders.ts";
import type { NightcapRecording } from "./ui-nightcap.ts";

/** What goes and what comes, in seconds: 2 chunks of 3 s. */
const STEP_S = 6;

export async function refreshWhilePlaying(page: Page, what: string, root: "custom" | "nightcap", made: NightcapRecording) {
  const id = `${root}/bg/${basename(made.dir)}`;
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
    { after: "added footage", moved: 0, by: STEP_S, change: () => made.append(2) },
    { after: "a trim", moved: -STEP_S, by: -STEP_S, change: () => made.trim(2) },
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
  made.trim(2);
  await refresh(-STEP_S);
  await sleep(1500);
  const at = await playheadSeconds(page);
  check(`${what}, a trim while paused: 40 s is now ${at} s, and it stays`, close(at, 40 - STEP_S, 1) && (await videoStandsStill(page)));
}
