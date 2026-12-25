// Several people in To review: who has which clip open, the question before opening one of those, Next clip
// passing over them, someone joining the open clip, and what Fireshare hears of the clip open here.

import type { Clip, FireshareMock } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, RECORDING_ID, check, until, DELETE, ENTER, ESC } from "../ui-driver.ts";
import {
  buttonIn,
  clipBar,
  clipBarButton,
  clipBarButtonWaiting,
  dialog,
  focusedText,
  focusedTitle,
  highlightRow,
  jobsTabs,
  openReviewEntry,
  recording,
  recordingIsReady,
  reviewChip,
  reviewEntry,
  reviewEntrySaying,
  reviewGroups,
  selectedHighlightRow,
  shows,
  statusItem,
  tab,
  toastTexts,
  transcript,
  transcriptWord,
  seer,
  goner,
} from "../ui-finders.ts";

const day = (n: number) => new Date(Date.UTC(2026, 11, n));
const clip = (title: string, uploader: string, since: number, more: Partial<Clip> = {}): Partial<Clip> => ({ title, uploader, heldAt: day(since), duration: 6, game: "Portal", ...more });

const [MINE, TAKEN, FREE, LATER] = ["c1", "c2", "c3", "c4"];
const OTHERS = "From others";
const TIM = dialog("tim is reviewing this clip");
const UNSAVED = dialog("Your last edit is not saved");
const HIGHLIGHT = "First seeded moment";

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  const gone = goner(page);
  const data = (id: string) => fireshare.clips.get(id)!;
  const reported = () => [...fireshare.reportedAt.keys()].join();
  const isReported = (id: string) => until(`only ${id || "nothing"} to be reported`, () => reported() === id);
  /** Opening the tab reads the list. */
  const readAgain = async () => {
    await page.click(tab("Jobs"));
    await page.click(tab("To review"));
  };
  const calls = () => fireshare.requests.filter((r) => r.path.endsWith("/reviewing")).map((r) => `${r.method} ${r.path.split("/")[3]}`);

  await until("the list", async () => (await jobsTabs(page))[1]?.includes("4"), 30_000);
  await page.click(tab("To review"));
  await see("who has which clip", reviewEntrySaying("Tim's", "tim is reviewing", OTHERS));
  const groups = JSON.stringify(await reviewGroups(page));
  check(
    `the rows name the others, never the caller's own account: ${groups}`,
    groups === JSON.stringify([["My clips", ["Mine 0:06 ui-check · Portal"]], [OTHERS, ["Tim's 0:06 tim · Portal tim is reviewing", "Free 0:06 ana · Portal", "Later 0:06 ana · Portal"]]]),
  );
  await page.screenshot("rows");

  await page.click(reviewEntry("Mine"));
  await see("the free clip at once", transcript("knap"));
  await isReported(MINE);

  await page.click(reviewEntry("Tim's", OTHERS));
  await see("the question", TIM);
  await page.screenshot("question");
  check("the clip isn't reported yet", reported() === MINE);
  check("the warning starts on Cancel, so a habit press doesn't go past it", (await focusedText(page)) === "Cancel");
  await page.key(ENTER);
  await gone("the question", TIM);
  await until("the focus back on the row", async () => (await focusedText(page)).startsWith("Tim's"));
  check("after Cancel the clip open before is still there", await shows(page, openReviewEntry("Mine")));
  check(`and nothing was withdrawn: ${calls().join()}`, calls().every((c) => !c.startsWith("DELETE")) && reported() === MINE);

  // An unsaved edit: its question comes after the other, never with it.
  const accept = fireshare.answer("PUT /api/clips/*/correction", { status: 400, body: { error: "Not today." } });
  await page.click(transcriptWord("knap"));
  await page.key(DELETE);
  await see("the failed save", clipBar("Not saved"));
  await page.click(reviewEntry("Tim's", OTHERS));
  await see("the question about Tim first", TIM);
  check("alone", !(await shows(page, UNSAVED)));
  await page.click(buttonIn("tim is reviewing this clip", "Open anyway"));
  await see("then the one about the edit", UNSAVED);
  check("alone, too", !(await shows(page, TIM)));
  await page.click(buttonIn("Your last edit is not saved", "Keep editing"));
  await gone("the question", UNSAVED);
  check("the clip stays open and reported", (await shows(page, openReviewEntry("Mine"))) && reported() === MINE);
  accept();
  await page.click(reviewEntry("Tim's", OTHERS));
  await see("the question again", TIM);
  await page.click(buttonIn("tim is reviewing this clip", "Open anyway"));
  if (await shows(page, UNSAVED)) await page.click(buttonIn("Your last edit is not saved", "Discard"));
  await see("the clip", openReviewEntry("Tim's", OTHERS));
  await see("who else has it, in the clip bar", clipBar("tim is reviewing it, too"));
  await isReported(TAKEN);
  await page.screenshot("open anyway");

  // Next clip: the one below is taken after the list was read.
  data(TAKEN).reviewing = [];
  await see("the transcript", transcript("knap"));
  await page.key("r");
  await see("Next clip", clipBarButton("Next clip"));
  await gone("the reviewed clip", reviewEntry("Tim's", OTHERS));
  data(FREE).reviewing = ["ana"];
  fireshare.answer("PUT /api/clips/*/reviewing", { delayMs: 2000 }, { times: 1 });
  await page.click(clipBarButton("Next clip"));
  await see("that Next clip is waiting for Fireshare", clipBarButtonWaiting("Next clip"));
  await page.screenshot("next clip waiting");
  await see("the clip after the one just taken", openReviewEntry("Later", OTHERS));
  await see("who took it, in the list", reviewEntrySaying("Free", "ana is reviewing", OTHERS));
  await isReported(LATER);

  // Someone joins: seen at the next renewal.
  data(LATER).reviewing = ["tim", "ana"];
  await until("who joined, in the clip bar", () => shows(page, clipBar("ana and tim are reviewing it, too")), 45_000);
  check("without a question", !(await shows(page, dialog("ana and tim are reviewing this clip"))));
  await page.screenshot("joined");
  await page.resize(960, 600);
  await page.screenshot("joined, small window");
  await page.resize(1400, 900);

  // Only clips others have are left.
  data(MINE).reviewing = ["tim"];
  await see("the transcript", transcript("knap"));
  await page.key("r");
  await see("that others have the rest", clipBarButton("Others have the rest"));
  await until("both to count as waiting", async () => (await jobsTabs(page))[1] === "[To review 2]", 30_000);
  await page.screenshot("others have the rest");
  data(MINE).reviewing = [];
  await readAgain();
  await see("Next clip once one is free again", clipBarButton("Next clip"));

  await page.key(ESC);
  await gone("the closed clip", clipBar("Later"));
  await isReported("");

  // The review chip of a highlight asks, too.
  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  await page.click(tab("Highlights"));
  await page.click(highlightRow(HIGHLIGHT));
  await until("the highlight to be selected", async () => (await selectedHighlightRow(page))?.title.includes(HIGHLIGHT));
  await page.key("a");
  await until("the picker", () => focusedTitle(page));
  await page.key(ENTER);
  await page.key(ENTER);
  await see("its upload", highlightRow(HIGHLIGHT, "Awaiting review"));
  const uploaded = fireshare.uploads[0].videoId;
  data(uploaded).reviewing = ["tim"];
  await page.click(reviewChip(HIGHLIGHT));
  await see("the question from the chip", TIM);
  await page.key(ESC);
  await gone("the question", TIM);
  check("Esc cancels: the recording is still open", (await recordingIsReady(page)) && reported() === "");
  await until("the focus not to be lost", async () => (await focusedText(page)) !== "BODY");

  // A failing report is not worth a word. The list has to be read again first: it still says that tim has the clip.
  data(uploaded).reviewing = [];
  await see("tim in the list", reviewEntrySaying(HIGHLIGHT, "tim is reviewing"));
  await readAgain();
  await gone("tim's name", reviewEntrySaying(HIGHLIGHT, "tim is reviewing"));
  fireshare.answer("PUT /api/clips/*/reviewing", { status: 502, body: "<h1>Bad Gateway</h1>" });
  await page.click(reviewChip(HIGHLIGHT));
  await see("the clip although it can't be reported", transcript("knap"));
  check("nothing says so", !(await shows(page, clipBar("reviewing"))) && (await toastTexts(page)).every((t) => t.startsWith("Approved")) && (await shows(page, statusItem("Fireshare connected"))));
  check("it isn't reported", reported() === "");
}

export default {
  fireshare: {
    tags: [],
    games: [],
    clips: {
      // The same account on another PC.
      [MINE]: clip("Mine", "ui-check", 9, { reviewing: ["ui-check"] }),
      [TAKEN]: clip("Tim's", "tim", 1, { reviewing: ["tim"] }),
      [FREE]: clip("Free", "ana", 2),
      [LATER]: clip("Later", "ana", 3),
    },
  },
  steps,
} satisfies Part;
