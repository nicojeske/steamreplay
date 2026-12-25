// Approving with Fireshare connected, in the real app against `fireshare-mock.ts`: people and game in
// the picker, the upload, a refused upload with its retry, then the transcript editor.
//
//   (cd src-tauri && cargo build --workspace) && node scripts/ui-check-fireshare.ts [--visible]

import { existsSync, readFileSync } from "node:fs";
import { mockFireshare } from "./fireshare-mock.ts";
import { type Page, RECORDING_ID, check, openedLinks, storedRecords, until, withApp, ENTER, DELETE, ESC, TAB } from "./ui-driver.ts";
import {
  button,
  clipBar,
  dialogButton,
  gameSelect,
  highlightRow,
  jobsTabs,
  personChip,
  pickerButton,
  pickerFocus,
  pickerRow,
  pickerText,
  recording,
  reviewChip,
  reviewEntry,
  rowButton,
  shows,
  tab,
  titleField,
  toast,
  transcript,
  transcriptWord,
  watchInFireshare,
  seer,
} from "./ui-finders.ts";

const CHUNKS = "POST /api/upload/token/chunked";

/** A clip somebody else uploaded. */
const TIMS = "7100";

const fireshare = await mockFireshare({
  games: [{ id: 7, name: "Deadlock" }, { id: 8, name: "Portal" }],
  tags: [{ id: 11, name: "Ana", color: "#ff5500" }, { id: 12, name: "Ben", color: "#0088ff" }],
  clips: { [TIMS]: { title: "Tim's clutch", uploader: "tim", game: "Portal", duration: 6 } },
});

const see = async (page: Page, what: string, xpath: string) => {
  await seer(page)(what, xpath);
  console.log(`ok  ${what}`);
};
const stored = (title: string) => storedRecords().find((r) => r.title === title);

async function steps(page: Page) {
  await page.click(recording(RECORDING_ID));
  await page.click(tab("Highlights"));

  const focus = async (what: string, name: string) => {
    await until(what, async () => (await pickerFocus(page)) === name);
    console.log(`ok  ${what}`);
  };

  await page.click(highlightRow("First seeded moment"));
  await page.key("a");
  await focus("A opens the picker in the title", "Highlight title");
  await see(page, "the people come from the mock", personChip("Ben"));
  check("title, people, game and buttons stand together", (await Promise.all([titleField, gameSelect, pickerButton("Cancel"), pickerButton("Approve")].map((x) => shows(page, x)))).every(Boolean));
  const row = await pickerRow(page);
  check("the reason is hidden, and all of the row is in sight", !row.text.includes("Seeded by ui-check") && row.inSight);
  for (const name of ["People", "Fireshare game", "Cancel", "Approve"]) {
    await page.key(TAB);
    await focus(`Tab goes on to ${name}`, name);
  }
  await page.key("2");
  await see(page, "2 ticks the second person, also from a button", personChip("Ben", true));
  await page.key(ESC);
  await until("Esc to close the picker", async () => (await pickerText(page)) === null);

  await page.key("a");
  await focus("A opens it again", "Highlight title");
  await see(page, "what was ticked is forgotten", personChip("Ben", false));
  await page.key(ENTER);
  await focus("Enter goes on to the people", "People");
  await page.key("2");
  await see(page, "2 ticks the second person", personChip("Ben", true));
  check("the hint names the game as next", (await pickerText(page))!.includes("Enter: game"));
  await page.screenshot("people");
  await page.key(ENTER);
  await focus("Enter goes on to the game", "Fireshare game");
  check("the hint says Enter: approve", (await pickerText(page))!.includes("Enter: approve"));
  await page.key("d");
  await page.key(ENTER);
  await see(page, "the row says kept and awaits review", highlightRow("First seeded moment", "kept", "Awaiting review"));
  const [upload] = fireshare.uploads;
  check("one upload, with title, person and game", fireshare.uploads.length === 1 && upload.title === "First seeded moment" && `${upload.tagIds}` === "12" && upload.gameId === 7);
  check("the record has the share link and the person", stored("First seeded moment")?.fireshareUrl === `${fireshare.url}/w/${upload.videoId}` && `${stored("First seeded moment")?.people}` === "Ben");

  const accept = fireshare.answer(CHUNKS, { status: 400, body: { error: "The disk is full." } });
  await page.click(highlightRow("Second seeded moment"));
  await page.key("a");
  await see(page, "the last person is ticked again", personChip("Ben", true));
  check("the game isn't asked again", !(await shows(page, gameSelect)));
  await page.click(pickerButton("Cancel"));
  await until("Cancel to close the picker", async () => (await pickerText(page)) === null);
  check("nothing was approved", stored("Second seeded moment")?.status === "suggested");
  await page.key("a");
  await see(page, "the picker is back", personChip("Ben", true));
  await page.click(pickerButton("Approve"));
  await see(page, "a refused upload shows Fireshare's reason", toast("The disk is full."));
  await page.click(highlightRow("Second seeded moment"));
  await see(page, "the row is kept but not on Fireshare", highlightRow("Second seeded moment", "kept", "not on Fireshare"));
  check("no second upload arrived", fireshare.uploads.length === 1);
  await page.screenshot("refused");
  accept();
  await page.click(rowButton("Second seeded moment", "Upload"));
  await see(page, "Upload works once the server accepts it", highlightRow("Second seeded moment", "Awaiting review"));

  await page.click(reviewChip("First seeded moment"));
  await see(page, "the transcript editor shows the mock's words", transcript("knap"));
  await page.screenshot("editor");
  await page.key("r");
  await until("the clip to be reviewed on the server", () => fireshare.clips.get(upload.videoId)?.reviewState === "reviewed");
  console.log("ok  R marks it reviewed on the server");

  await page.click(tab("To review"));
  await until("the reviewed clip to leave To review", async () => !(await shows(page, reviewEntry("First seeded moment"))));

  await page.click(reviewEntry("Tim's clutch", "From others"));
  await see(page, "someone else's clip opens, with its Uploader", clipBar("Clip by tim · 2 left to review"));
  await see(page, "its video isn't here, which the player says", watchInFireshare);
  await page.click(watchInFireshare);
  await until("Tim's clip in the browser", () => existsSync(openedLinks) && readFileSync(openedLinks, "utf8").includes(`${fireshare.url}/w/${TIMS}`));
  await page.click(transcriptWord("knap"));
  await page.key(DELETE);
  await until("the correction of Tim's clip", () => fireshare.clips.get(TIMS)?.correction?.transcript.words.every((w) => w.text !== "knap"));
  await page.screenshot("someone else's clip");
  await page.key("r");
  await until("Tim's clip to be reviewed on the server", () => fireshare.clips.get(TIMS)?.reviewState === "reviewed");
  await until("Tim's clip to leave To review", async () => !(await shows(page, reviewEntry("Tim's clutch", "From others"))));
  check("it leaves the count, too", (await jobsTabs(page))[1] === "[To review 1]");
  console.log("ok  someone else's clip is corrected and reviewed without its video");

  await page.click(reviewEntry("Second seeded moment"));
  await until("the second clip in the editor", () => fireshare.requestsTo("GET /api/clips/*/context").some((r) => r.path.includes(fireshare.uploads[1].videoId)));
  await see(page, "To review opens a clip in the editor", transcript("knap"));

  fireshare.answer("PUT /api/clips/*/correction", { status: 400, body: { error: "Not today." } });
  await page.click(transcriptWord("knap"));
  await page.key(DELETE);
  await page.click(button("Close the window"));
  await see(page, "closing the window with an unsaved edit asks first", dialogButton("Discard"));
  await page.click(dialogButton("Keep editing"));
  await until("the question to go", async () => !(await shows(page, dialogButton("Discard"))));
  check("the window stays open with the clip", await shows(page, transcript("")));
}

await withApp(steps, { fireshare });
