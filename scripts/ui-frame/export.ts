// The Export form without Fireshare: Export clip is the main button and has Ctrl+E, the buttons stay
// in sight, and the folded panel exports or says why it can't.

import type { Part } from "../ui-check-frame.ts";
import { combo, CTRL, ESC, ledger, seek } from "../ui-cutting.ts";
import { type Page, RECORDING_ID, check, sleep, until } from "../ui-driver.ts";
import {
  button,
  dialogButton,
  divider,
  exportButtonsInSight,
  exportCardText,
  exportFolderField,
  exportNotice,
  foldedExportButton,
  hasExportsTrack,
  recording,
  recordingIsReady,
  shortcutText,
  shows,
} from "../ui-finders.ts";

async function steps(page: Page) {
  const see = (what: string, xpath: string) => until(what, () => shows(page, xpath));
  const buttons = async (when: string) => check(`${when}, both buttons are in sight, Export clip first`, (await exportButtonsInSight(page)).join() === "Export clipCtrl+E,Export & upload");
  const fold = async () => {
    await page.click(button("Fold the panel"));
    await see("the main button in the title line", foldedExportButton("Export clip"));
  };

  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  await buttons("at the default height");
  await page.key("?");
  check("the shortcut list says that Ctrl+E exports", (await until("Ctrl+E", () => shortcutText(page, "Ctrl+E"))) === "Export the selection");
  await page.key(ESC);

  await fold();
  await page.screenshot("folded");
  await page.click(foldedExportButton("Export clip"));
  await see("the unfolded panel", button("Fold the panel"));
  check("without a selection, the folded button unfolds the panel, which says how to select", (await exportCardText(page)).includes("Press"));

  await page.click(button("Advanced"));
  await buttons("with Advanced open");
  await page.screenshot("advanced");
  await page.drag(divider("Resize Export"), 0, 300);
  await buttons("at the smallest height");
  await page.drag(divider("Resize Export"), 0, -500);
  await buttons("at the largest height");
  await page.screenshot("advanced, large");
  await page.drag(divider("Resize Export"), 0, 300);
  await page.click(button("Advanced"));

  await seek(page, 10);
  await page.key("i");
  await seek(page, 20);
  await page.key("o");
  await page.click(exportFolderField);
  await combo(page, CTRL, "a");
  for (const c of "/nowhere") await page.key(c);
  await fold();
  await page.click(foldedExportButton("Export clip"));
  await see("the notice", exportNotice("This folder doesn't exist."));
  await buttons("with the notice");
  await page.screenshot("notice");
  check("a folder that isn't there unfolds the panel and exports nothing", ledger().length === 0);
  await page.click(button("Use the default folder"));

  await fold();
  await page.click(foldedExportButton("Export clip"));
  await until("the clip in the ledger", () => ledger().length === 1, 30_000);
  // It moves the waveform, which is clicked next.
  await until("the Exports track", () => hasExportsTrack(page));
  check("the folded button exports, and the panel stays folded", await shows(page, foldedExportButton("Export clip")));

  await seek(page, 19);
  await page.key("o");
  await combo(page, CTRL, "e");
  await page.click(dialogButton("Cancel"));
  await sleep(500);
  check("Ctrl+E asks about a clipped selection, and Cancel exports nothing", ledger().length === 1);
}

export default { steps } satisfies Part;
