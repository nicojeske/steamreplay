// The videos of clips that aren't on this PC: the download with its progress, the next clip fetched
// ahead, and a download that breaks off, with its Retry. Clips others have open are not fetched ahead, and
// the question about one leaves the open clip's download alone.

import { existsSync, readFileSync } from "node:fs";
import { type FireshareMock, sampleVideo } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, check, openedLinks, until, DELETE } from "../ui-driver.ts";
import {
  buttonIn,
  clipBar,
  clipBarButton,
  clipPlayer,
  clipVideoShows,
  clipWaveformShows,
  dialog,
  failedDownloadButton,
  goner,
  openReviewEntry,
  reviewEntry,
  reviewEntrySaying,
  seer,
  shows,
  tab,
  transcript,
  transcriptWord,
} from "../ui-finders.ts";

const OTHERS = "From others";
const VIDEO = "GET /api/clips/*/review-video";
const day = (n: number) => new Date(Date.UTC(2026, 11, n));
/** Longest waiting first. */
const [FIRST, SECOND, THIRD, FOURTH, FIFTH] = ["b1", "b2", "b3", "b4", "b5"];
const ANA = dialog("ana is reviewing this clip");

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  const gone = goner(page);
  const video = (what: string) => until(what, () => clipVideoShows(page), 30_000);
  const asked = (id: string) => fireshare.requestsTo(VIDEO).filter((r) => r.path.includes(`/${id}/`));
  /** Someone else opens or leaves a clip; opening the tab reads the list. */
  const setReviewing = async (id: string, names: string[]) => {
    fireshare.clips.get(id)!.reviewing = names;
    await page.click(tab("Jobs"));
    await page.click(tab("To review"));
  };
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
  await page.click(reviewEntry("Fourth", OTHERS));
  await see("the question about a clip ana has open", ANA);
  await page.click(buttonIn("ana is reviewing this clip", "Cancel"));
  await gone("the question", ANA);
  check("after Cancel the first clip's download still runs", await shows(page, clipPlayer("Downloading the video… 50%")));
  check("no other video was asked for, and nothing is fetched ahead yet", fireshare.requestsTo(VIDEO).length === 1);
  slow();
  goOn();
  await video("the first video");
  check("it was downloaded in one go", asked(FIRST).length === 1);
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

  check("the fourth clip isn't fetched ahead while ana has it", asked(FOURTH).length === 0);
  await until("the clip after it to be fetched ahead instead", () => asked(FIFTH).length === 1);
  // The clip fetched ahead changes hands while its video is on the way.
  const stuck = fireshare.answer(VIDEO, { pause: { after: half, until: new Promise<void>((go) => (goOn = go)) } });
  await setReviewing(FOURTH, []);
  await until("the fourth clip's video to be fetched ahead once it is free", () => asked(FOURTH).length === 1);
  stuck();
  await setReviewing(FOURTH, ["ana"]);
  await see("ana in the list", reviewEntrySaying("Fourth", "ana is reviewing", OTHERS));
  // One download runs at a time, so this one was given up.
  await until("the fifth clip's to be fetched in its place", () => asked(FIFTH).length === 2);
  goOn();
  await page.key("r");
  await page.click(clipBarButton("Next clip"));
  await see("the fifth clip", openReviewEntry("Fifth", OTHERS));
  await video("the fifth video");
  check("nothing more was downloaded for it, nor for the fourth", asked(FIFTH).length === 2 && asked(FOURTH).length === 1);
}

export default {
  fireshare: {
    clips: Object.fromEntries([[FIRST, "First"], [SECOND, "Second"], [THIRD, "Third"], [FOURTH, "Fourth"], [FIFTH, "Fifth"]].map(([id, title], i) => [id, { title, reviewing: id === FOURTH ? ["ana"] : [], uploader: "tim", heldAt: day(i + 1), duration: 6, game: "Portal" }])),
  },
  steps,
} satisfies Part;
