// The open recording is still being written: its newest chunk is left out until it is finished, and after
// Refresh the new footage is on the timeline and plays. Then its oldest footage is deleted while it is open:
// a seek into that goes on behind it, and playing does too.

import { basename, join } from "node:path";
import type { Part } from "../ui-check-frame.ts";
import { close } from "../ui-cutting.ts";
import { type Page, check, runDir, until } from "../ui-driver.ts";
import { button, lengthText, pageText, playheadSeconds, recording, recordingIsReady, trackPoint, videoStandsStill } from "../ui-finders.ts";
import { makeNightcap } from "../ui-nightcap.ts";

async function steps(page: Page) {
  // Over a minute at every step: the Library hides shorter ones.
  const nightcap = makeNightcap(join(runDir, "gamerecordings"), { chunks: 24 });
  const id = `custom/bg/${basename(nightcap.dir)}`;
  const shown = async (what: string, wanted: string) => {
    await page.click(button("Refresh the recordings"));
    await until(`${what}: ${wanted}`, async () => (await lengthText(page)).includes(wanted), 60_000);
    await until("its timeline and video", () => recordingIsReady(page), 60_000);
    console.log(`ok  ${what}: ${wanted}`);
  };
  const click = async (t: number, lengthS: number) => {
    await page.key("k");
    const at = await trackPoint(page, "Markers", t, lengthS);
    await page.perform({
      type: "pointer",
      id: "mouse",
      actions: [{ type: "pointerMove", ...at }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }],
    });
  };
  const standsAt = (what: string, t: number) =>
    until(`${what} (${t} s)`, async () => (await videoStandsStill(page)) && close(await playheadSeconds(page), t, 0.4), 30_000);
  const playsFrom = async (t: number) => {
    await page.key(" ");
    await until(`it to play on from ${t} s`, async () => (await playheadSeconds(page)) > t + 1.5, 30_000);
    await page.key("k");
    await until("the video to stop", () => videoStandsStill(page));
  };

  nightcap.age("recording");
  await page.click(button("Refresh the recordings"));
  await page.click(recording(id));
  await until("the recording", () => recordingIsReady(page), 60_000);
  check(`being written, 23 of its 24 chunks count: ${await lengthText(page)}`, (await lengthText(page)).includes("1:09"));
  await page.screenshot("being written");

  nightcap.append(2);
  nightcap.age("recording");
  await shown("two chunks later", "1:15");
  await click(71, 75);
  await standsAt("the new footage is there", 71);
  await playsFrom(71);
  nightcap.age(6);
  await shown("finished, it has its last chunk", "1:18");
  await page.screenshot("finished");

  // Far from the start, so that the first chunks aren't loaded any more.
  await click(62, 78);
  await standsAt("a seek", 62);
  nightcap.trim(6);
  await click(5, 78);
  await standsAt("a seek into deleted footage goes on behind it", 18);
  await page.screenshot("behind it");
  await playsFrom(18);
  check("no error is shown", !/could not|failed|not found/i.test(await pageText(page)));
  await page.screenshot("deleted footage");
  await shown("without the deleted footage", "1:00");
  await click(2, 60);
  await standsAt("its new start", 2);
  await playsFrom(2);
  await page.screenshot("trimmed");
}

export default { steps } satisfies Part;
