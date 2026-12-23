// Approving with Fireshare connected, in the real app against `fireshare-mock.ts`: people and game in
// the picker, the upload, a refused upload with its retry, then the transcript editor.
//
//   (cd src-tauri && cargo build --workspace) && node scripts/ui-check-fireshare.ts [--visible]

import { mockFireshare } from "./fireshare-mock.ts";
import { type Page, RECORDING_ID, check, storedRecords, until, withApp } from "./ui-driver.ts";

const ENTER = "\uE007";
const CHUNKS = "POST /api/upload/token/chunked";

const fireshare = await mockFireshare({
  games: [{ id: 7, name: "Deadlock" }, { id: 8, name: "Portal" }],
  tags: [{ id: 11, name: "Ana", color: "#ff5500" }, { id: 12, name: "Ben", color: "#0088ff" }],
});

const row = (title: string) => `//li[contains(@class,"highlight")][contains(.,"${title}")]`;
const shows = (page: Page, xpath: string) =>
  page.js<boolean>(`return document.evaluate(arguments[0], document, null, XPathResult.BOOLEAN_TYPE, null).booleanValue`, `boolean(${xpath})`);
const see = async (page: Page, what: string, xpath: string) => {
  await until(what, () => shows(page, xpath), 30_000);
  console.log(`ok  ${what}`);
};
const stored = (title: string) => storedRecords().find((r) => r.title === title);

async function steps(page: Page) {
  await page.click(`//*[@data-id="${RECORDING_ID}"]`);
  await page.click(`//*[@role="tab"][contains(.,"Highlights")]`);

  await page.click(row("First seeded moment"));
  await page.key("a");
  await see(page, "A opens the picker", `//input[@aria-label="Highlight title"]`);
  await page.key(ENTER);
  await see(page, "the people come from the mock", `//*[contains(@class,"tag-chip")][contains(.,"Ben")]`);
  await page.key("2");
  await see(page, "2 ticks the second person", `//*[contains(@class,"tag-chip")][contains(.,"Ben")][@aria-pressed="true"]`);
  await page.screenshot("people");
  await page.key(ENTER);
  await see(page, "the game is asked once", `//select[@aria-label="Fireshare game"]`);
  await page.key("d");
  await page.key(ENTER);
  await see(page, "the row says kept and awaits review", `${row("First seeded moment")}[contains(.,"kept")]//*[contains(.,"Awaiting review")]`);
  const [upload] = fireshare.uploads;
  check("one upload, with title, person and game", fireshare.uploads.length === 1 && upload.title === "First seeded moment" && `${upload.tagIds}` === "12" && upload.gameId === 7);
  check("the record has the share link and the person", stored("First seeded moment")?.fireshareUrl === `${fireshare.url}/w/${upload.videoId}` && `${stored("First seeded moment")?.people}` === "Ben");

  const accept = fireshare.answer(CHUNKS, { status: 400, body: { error: "The disk is full." } });
  await page.click(row("Second seeded moment"));
  await page.key("a");
  await see(page, "A opens the picker again", `//input[@aria-label="Highlight title"]`);
  await page.key(ENTER);
  await see(page, "the last person is ticked again", `//*[contains(@class,"tag-chip")][contains(.,"Ben")][@aria-pressed="true"]`);
  await page.key(ENTER);
  await see(page, "a refused upload shows Fireshare's reason", `//*[contains(@class,"toast")][contains(.,"The disk is full.")]`);
  await see(page, "the row is kept but not on Fireshare", `${row("Second seeded moment")}[contains(.,"kept")][contains(.,"not on Fireshare")]`);
  check("no second upload arrived", fireshare.uploads.length === 1);
  await page.screenshot("refused");
  accept();
  await page.click(`${row("Second seeded moment")}//button[contains(.,"Upload")]`);
  await see(page, "Upload works once the server accepts it", `${row("Second seeded moment")}//*[contains(.,"Awaiting review")]`);

  await page.click(`${row("First seeded moment")}//button[contains(@class,"review-chip")]`);
  await see(page, "the transcript editor shows the mock's words", `//aside[@aria-label="Transcript"][contains(.,"knap")]`);
  await page.screenshot("editor");
  await page.key("r");
  await until("the clip to be reviewed on the server", () => fireshare.clips.get(upload.videoId)?.reviewState === "reviewed");
  console.log("ok  R marks it reviewed on the server");
}

await withApp(steps, { fireshare });
