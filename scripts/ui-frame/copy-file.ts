// Copy file on an export, in Jobs and in the popover on the Exports track: the file itself is on the
// clipboard, not its path. A file that is gone leaves the clipboard as it was. "Show in folder" is only
// pressed for a file that is gone: else it opens your desktop's file manager.

import { renameSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Part } from "../ui-check-frame.ts";
import { type Page, RECORDING_ID, check, clipboard, ownClipboard, runDir, until } from "../ui-driver.ts";
import {
  exportClipButton,
  exportDetailsButton,
  exportDetailsText,
  exportNameField,
  exportsTrackPoint,
  highlightRow,
  jobButton,
  recording,
  recordingIsReady,
  seer,
  selectedHighlightRow,
  tab,
  toast,
  button,
} from "../ui-finders.ts";

const NAME = "Grüße aus Köln #1";

/** The files on the clipboard, as a program that they are pasted into gets them. */
const copiedFiles = () => clipboard("text/uri-list")?.split("\r\n").map((uri) => fileURLToPath(uri)) ?? [];

async function steps(page: Page) {
  if (!ownClipboard()) {
    console.log("skipped: needs wl-clipboard and a headless KWin, so that nothing lands on your own clipboard");
    return;
  }
  const see = seer(page);
  const file = join(runDir, "exports", `${NAME}.mp4`);
  const isCopied = () => copiedFiles().join() === file;

  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  await page.click(highlightRow("Second seeded moment"));
  await until("the suggestion to be selected", async () => (await selectedHighlightRow(page))?.title.includes("Second seeded moment"));
  await page.click(tab("Export"));
  await page.click(exportNameField);
  for (const c of NAME) await page.key(c);
  await page.click(exportClipButton);

  await see("Copy file on the finished export", jobButton(NAME, "Copy file"));
  await page.click(jobButton(NAME, "Copy file"));
  await see("the toast", toast("Clip copied"));
  await until("the file on the clipboard", isCopied);
  console.log("ok  Copy file in Jobs copies the file itself, also with spaces and umlauts in its name");
  await page.screenshot("copied from Jobs");

  const openPopover = async () => {
    const at = await exportsTrackPoint(page, 22);
    await page.perform({ type: "pointer", id: "mouse", actions: [{ type: "pointerMove", ...at }, { type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }] });
    await see("the popover", exportDetailsButton("Copy file"));
  };
  await openPopover();
  await page.screenshot("popover");
  renameSync(file, `${file}.away`);
  await page.click(exportDetailsButton("Copy file"));
  const gone = `Could not copy “${NAME}”: The file is gone, or its drive is not connected.`;
  await see("the error for a file that is gone", toast(gone));
  check("a file that is gone is an error, and the clipboard stays as it was", isCopied());
  await page.screenshot("file gone");

  await page.click(`${toast(gone)}${button("Copy")}`);
  await until("the error's text on the clipboard", () => clipboard("text/plain") === gone);
  check("copying text still works, and takes the file off the clipboard", clipboard("text/uri-list") === null);

  if (!(await exportDetailsText(page))) await openPopover();
  await page.click(exportDetailsButton("Show in folder"));
  await see("the error of Show in folder", toast(`Could not show “${NAME}” in its folder: The file is gone, or its drive is not connected.`));
  console.log("ok  Show in folder says the same when the file is gone");

  renameSync(`${file}.away`, file);
  if (!(await exportDetailsText(page))) await openPopover();
  await page.click(exportDetailsButton("Copy file"));
  await until("the file on the clipboard", isCopied);
  console.log("ok  Copy file in the popover copies it, too");
}

export default { steps } satisfies Part;
