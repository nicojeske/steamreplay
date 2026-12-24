// The Export form with Fireshare connected: Export & upload is the main button and has Ctrl+E.

import type { Part } from "../ui-check-frame.ts";
import { combo, CTRL, ESC, ledger, seek } from "../ui-cutting.ts";
import { type Page, RECORDING_ID, check, until } from "../ui-driver.ts";
import {
  button,
  dialogButton,
  dialogSubmit,
  dialogSubmitText,
  exportButtonsInSight,
  exportClipButton,
  foldedExportButton,
  hasExportsTrack,
  recording,
  recordingIsReady,
  shortcutText,
  shows,
  uploadRangeText,
} from "../ui-finders.ts";
import type { FireshareMock } from "../fireshare-mock.ts";

async function steps(page: Page, fireshare: FireshareMock) {
  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  await until("both buttons, Export & upload first", async () => (await exportButtonsInSight(page)).join() === "Export & uploadCtrl+E,Export clip");
  await page.key("?");
  check("the shortcut list says that Ctrl+E uploads too", (await until("Ctrl+E", () => shortcutText(page, "Ctrl+E"))) === "Export & upload the selection");
  await page.key(ESC);

  await seek(page, 10);
  await page.key("i");
  await seek(page, 20);
  await page.key("o");
  await page.screenshot("connected");
  await combo(page, CTRL, "e");
  await until("the upload dialog", () => uploadRangeText(page));
  await page.screenshot("upload dialog");
  await page.key(ESC);
  await until("the dialog to close", async () => !(await uploadRangeText(page)));
  check("Ctrl+E opens the upload dialog, and Esc exports nothing", ledger().length === 0);

  await page.click(exportClipButton);
  await until("the clip in the ledger", () => ledger().length === 1, 30_000);
  // It moves the waveform, which is clicked next.
  await until("the Exports track", () => hasExportsTrack(page));
  check("Export clip beside it only exports", fireshare.uploads.length === 0 && !ledger()[0].fireshareUrl);

  await seek(page, 19);
  await page.key("o");
  await page.click(button("Fold the panel"));
  await page.click(foldedExportButton("Export & upload"));
  await until("the question", () => shows(page, dialogButton("Export anyway")));
  check("a clipped selection is asked about before the upload dialog", !(await uploadRangeText(page)));
  await page.click(dialogButton("Export anyway"));
  await until("the upload dialog", () => uploadRangeText(page));
  check("which then exports and uploads", (await dialogSubmitText(page)) === "Export & upload");
  await page.click(dialogSubmit);
  await until("the uploaded clip in the ledger", () => ledger().some((e) => e.fireshareUrl), 30_000);
  check("one new clip, uploaded once", ledger().length === 2 && fireshare.uploads.length === 1);
}

export default { fireshare: { games: [{ id: 7, name: "Deadlock" }], tags: [] }, steps } satisfies Part;
