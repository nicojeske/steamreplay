// A clip has the same name in Jobs, the status bar, on the Exports track and in "Already clipped":
// the title it was uploaded with, else its range in the recording.

import { basename } from "node:path";
import type { FireshareMock } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { ledger, seek } from "../ui-cutting.ts";
import { type Page, RECORDING_ID, check, combo, until, CTRL, ENTER, ESC } from "../ui-driver.ts";
import {
  button,
  clippedNames,
  dialogButton,
  dialogSubmit,
  divider,
  exportAndUploadButton,
  exportClipButton,
  exportDetailsText,
  focusBlock,
  jobRow,
  jobTitles,
  panelSize,
  recording,
  recordingIsReady,
  seer,
  statusItem,
  trackBlocks,
  uploadTitleField,
} from "../ui-finders.ts";

const TITLE = "Party time";
const CHUNKS = "POST /api/upload/token/chunked";

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  const select = async (from: number, to: number) => {
    await seek(page, from);
    await page.key("i");
    await seek(page, to);
    await page.key("o");
  };
  const blocks = async () => (await trackBlocks(page, "Exports")).map((b) => b.label.replace(/^Export /, ""));

  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  for (const [i, [from, to]] of [[10, 20], [32, 40]].entries()) {
    await select(from, to);
    await page.click(exportClipButton);
    await until("the clip in the ledger", () => ledger().length === i + 1, 30_000);
    await until("its mark on the Exports track", async () => (await blocks()).length === i + 1);
  }
  await page.drag(divider("Resize the left column"), -300, 0);
  check("the left column is at its narrowest", (await panelSize(page, "Jobs"))?.width === 220);
  const untitled = await until("both rows", async () => ((await jobTitles(page)).length === 2 ? jobTitles(page) : null));
  check(`two clips without a title go by their ranges: ${untitled.map((r) => r.title).join(", ")}`, untitled.every((r, i) => r.title.startsWith(["0:32–0:40", "0:10–0:20"][i])));
  check("the second line doesn't say the range again", untitled.every((r) => !r.meta.includes("–")));
  check("the track calls them the same", (await blocks()).every((label, i) => label.startsWith(["0:10–0:20", "0:32–0:40"][i])));
  await page.screenshot("untitled, narrow");

  await select(10, 19);
  await page.click(exportAndUploadButton);
  await until("the question", async () => (await clippedNames(page)).join() === "0:10–0:20");
  console.log("ok  Already clipped names the clip by its range");
  await page.click(dialogButton("Export anyway"));
  await page.click(uploadTitleField);
  await combo(page, CTRL, "a");
  for (const c of TITLE) await page.key(c);
  const fast = fireshare.answer(CHUNKS, { delayMs: 20_000 });
  await page.click(dialogSubmit);
  await see("the running job under the title just typed", jobRow(TITLE, "0:10–0:19"));
  await see("the same in the status bar", statusItem(TITLE));
  await see("the upload", jobRow(TITLE, "uploading"));
  await until("the title on the track during the upload", async () => (await blocks()).some((label) => label.startsWith(TITLE)));
  await page.screenshot("uploading");
  fast();
  const uploaded = await until("the uploaded clip in the ledger", () => ledger().find((e) => e.fireshareUrl), 40_000);
  await see("the finished job", jobRow(TITLE, "on Fireshare"));

  const everywhere = async (when: string) => {
    const [row] = await until("the row of the clip", async () => (await jobTitles(page)).filter((r) => r.title === TITLE && r.meta.startsWith("0:10–0:19")));
    check(`${when}, its row says the range and its tooltip the file: ${row.meta}`, row.tooltip.endsWith(basename(uploaded.path)));
    await focusBlock(page, "Exports", TITLE);
    await page.key(ENTER);
    await until("the popover to say the title", async () => (await exportDetailsText(page))?.startsWith(TITLE));
    await page.screenshot(`popover, ${when}`);
    await page.key(ESC);
    await until("the popover to close", async () => (await exportDetailsText(page)) === null);
  };
  await everywhere("in the same session");
  await page.reload();
  await until("the recording after a reload", () => recordingIsReady(page).catch(() => false), 30_000);
  await until("the clips on the track", async () => (await blocks()).length === 3);
  await everywhere("after a restart");

  // Inside the selection that the popover left: a click on its edge would drag that.
  await select(12, 17);
  await page.click(exportClipButton);
  const names = await until("the question again", async () => ((await clippedNames(page)).length === 2 ? clippedNames(page) : null));
  check(`Already clipped calls it by its title too: ${names.join(", ")}`, names.includes(TITLE) && names.includes("0:10–0:20"));
  await page.screenshot("already clipped");
  await page.click(button("Cancel"));
}

export default { fireshare: { games: [{ id: 7, name: "Deadlock" }], tags: [] }, steps } satisfies Part;
