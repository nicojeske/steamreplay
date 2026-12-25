// The videos of clips that aren't on this PC: the download with its progress, the next clip fetched
// ahead, and a download that breaks off, with its Retry.

import { existsSync, readFileSync } from "node:fs";
import { type FireshareMock, sampleVideo } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, check, openedLinks, until, DELETE } from "../ui-driver.ts";
import { clipBar, clipBarButton, clipPlayer, clipVideoShows, clipWaveformShows, failedDownloadButton, openReviewEntry, reviewEntry, shows, tab, transcript, transcriptWord, seer } from "../ui-finders.ts";

const OTHERS = "From others";
const VIDEO = "GET /api/clips/*/review-video";
const day = (n: number) => new Date(Date.UTC(2026, 11, n));
/** Longest waiting first. */
const [FIRST, SECOND, THIRD] = ["b1", "b2", "b3"];

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  const video = (what: string) => until(what, () => clipVideoShows(page), 30_000);
  const asked = (id: string) => fireshare.requestsTo(VIDEO).filter((r) => r.path.includes(`/${id}/`));
  const half = Math.floor(sampleVideo().length / 2);

  let goOn = () => {};
  const slow = fireshare.answer(VIDEO, { pause: { after: half, until: new Promise<void>((go) => (goOn = go)) } });
  await page.click(tab("To review"));
  await page.click(reviewEntry("First", OTHERS));
  await see("how far the download is", clipPlayer("Downloading the video… 50%"));
  await page.screenshot("downloading");
  await page.click(transcriptWord("knap"));
  await page.key(DELETE);
  await until("a correction while the video loads", () => fireshare.clips.get(FIRST)?.correction?.transcript.words.every((w) => w.text !== "knap"));
  check("nothing is fetched ahead yet", fireshare.requestsTo(VIDEO).length === 1);
  slow();
  goOn();
  await video("the first video");
  await until("its waveform", () => clipWaveformShows(page));

  await until("the second clip's video to be fetched ahead", () => asked(SECOND).length === 1);
  const breaksOff = fireshare.answer(VIDEO, { cutAfter: half });
  await page.key("r");
  await page.click(clipBarButton("Next clip"));
  await see("the second clip", openReviewEntry("Second", OTHERS));
  await video("the second video");
  check("it was downloaded once", asked(SECOND).length === 1);
  await until("the third clip's video to be fetched ahead", () => asked(THIRD).length === 1);
  await see("the transcript", transcript("knap"));
  check("that it broke off shows nowhere", !(await shows(page, `//*[contains(.,"broke off")]`)));

  breaksOff();
  const refuses = fireshare.answer(VIDEO, { status: 403, body: { error: "Not today." } });
  await page.key("r");
  await page.click(clipBarButton("Next clip"));
  await see("the third clip", clipBar("Third"));
  await see("why there is no video", clipPlayer("Not today."));
  check("opening it tried again", asked(THIRD).length === 2);
  await see("its transcript", transcript("knap"));
  await page.screenshot("failed");
  await page.click(failedDownloadButton("Open in Fireshare"));
  await until("the clip in the browser", () => existsSync(openedLinks) && readFileSync(openedLinks, "utf8").includes(`${fireshare.url}/w/${THIRD}`));
  await page.click(transcriptWord("knap"));
  await page.key(DELETE);
  await until("a correction without the video", () => fireshare.clips.get(THIRD)?.correction != null);
  refuses();
  await page.click(failedDownloadButton("Retry"));
  await video("the third video");
  const ranges = asked(THIRD).map((r) => r.headers.range);
  check(`Retry went on where the first try stopped: ${ranges}`, /^bytes=[1-9]\d*-$/.test(ranges[2] ?? ""));
  await page.screenshot("plays");
}

export default {
  fireshare: {
    clips: Object.fromEntries([[FIRST, "First"], [SECOND, "Second"], [THIRD, "Third"]].map(([id, title], i) => [id, { title, uploader: "tim", heldAt: day(i + 1), duration: 6, game: "Portal" }])),
  },
  steps,
} satisfies Part;
