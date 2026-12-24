// The keys of the Export form and the upload dialog: Ctrl+E without a selection, Enter in Name with
// and without Fireshare, what the dialog says Enter does, and that a missing connection comes first.

import type { FireshareMock } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { ledger, seek } from "../ui-cutting.ts";
import { type Page, RECORDING_ID, check, combo, until, CTRL, ENTER, ESC, SHIFT, TAB } from "../ui-driver.ts";
import {
  button,
  buttonIn,
  connectCode,
  dialog,
  dialogSaying,
  exportAndUploadButton,
  exportClipButton,
  exportNameField,
  foldedExportButton,
  goner,
  recording,
  recordingIsReady,
  seer,
  settingsTab,
  shows,
  toast,
  uploadFocus,
  uploadHint,
} from "../ui-finders.ts";

const UPLOAD = "Upload to Fireshare";
const CLIPPED = "Already clipped";
const NOT_CONNECTED = dialogSaying(UPLOAD, "Fireshare is not connected.");
const DIGITS = "1–9: people";

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  const gone = goner(page);
  /** A key pressed after Enter in Name would be typed there. */
  const leaveName = () => page.js("document.activeElement.blur()");
  const select = async (from: number, to: number) => {
    await leaveName();
    await seek(page, from);
    await page.key("i");
    await seek(page, to);
    await page.key("o");
  };
  const enterInName = async () => {
    await page.click(exportNameField);
    await page.key(ENTER);
  };
  /** An Enter that is still held: WebDriver sends no repeats. Whether the app stops it from doing anything. */
  const heldEnterStops = () =>
    page.js<boolean>(`return !document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true }))`);
  const hint = async (where: string, wanted: string) => {
    await until(`the keyboard on ${where}`, async () => (await uploadFocus(page))?.startsWith(where));
    const says = await uploadHint(page);
    check(`on ${where} the hint says "${says}"`, says === wanted);
  };
  const openConnection = async () => {
    await leaveName();
    await combo(page, CTRL, ",");
    await page.click(settingsTab("Fireshare"));
  };
  const closeSettings = async () => {
    await page.key(ESC);
    await gone("the settings", dialog("Settings"));
  };

  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  await see("the form with Fireshare", exportAndUploadButton);
  await page.click(button("Fold the panel"));
  await see("the folded form", foldedExportButton("Export & upload"));
  await combo(page, CTRL, "e");
  await see("the hint", toast("Nothing to export: select a suggestion or a stretch of the recording"));
  await see("the form in sight", button("Fold the panel"));
  await page.screenshot("nothing to export");

  await select(10, 20);
  await page.click(exportNameField);
  for (const c of "ace") await page.key(c);
  await page.key(ENTER);
  await see("Enter in Name to open the upload dialog", dialog(UPLOAD));
  await until("the people", async () => (await shows(page, buttonIn(UPLOAD, "Nico1"))));
  await hint("Title", "Enter: people");
  check("an Enter held since the Name field stops in the title", (await heldEnterStops()) && (await uploadFocus(page)) === "Title");
  await page.screenshot("upload dialog, title");
  await page.key(ENTER);
  await hint("People", `Enter: Export & upload · ${DIGITS}`);
  await page.screenshot("upload dialog, people");
  await page.key(TAB);
  await hint("Nico", `Enter: Export & upload · ${DIGITS}`);
  await page.key(TAB);
  await hint("Cancel", `Enter: cancel · ${DIGITS}`);
  await page.key(TAB);
  await hint("Export & upload", `Enter: Export & upload · ${DIGITS}`);
  await page.key(TAB);
  await hint("Close", "Enter: close");
  await page.key(ENTER);
  await gone("the dialog, by Enter on ×", dialog(UPLOAD));
  check("nothing is exported so far", ledger().length === 0);

  await enterInName();
  await see("the dialog again", dialog(UPLOAD));
  await until("the people", async () => (await shows(page, buttonIn(UPLOAD, "Nico1"))));
  await page.key(TAB);
  await hint("Reload games and tags", `Enter: reload · ${DIGITS}`);
  await page.key(ENTER);
  await until("the game list after the reload", () => shows(page, buttonIn(UPLOAD, "Nico1")));
  await page.key(TAB);
  await hint("Game", "Enter: Export & upload");
  await page.key(ENTER);
  await gone("the dialog, by Enter in the game list", dialog(UPLOAD));
  await until("the uploaded clip in the ledger", () => ledger().some((e) => e.fireshareUrl), 30_000);
  check("the clip has the typed name", ledger().length === 1 && ledger()[0].path.endsWith("/ace.mp4"));

  await openConnection();
  await page.click(buttonIn("Settings", "Disconnect"));
  await page.click(buttonIn("Disconnect from Fireshare?", "Disconnect"));
  await see("Connect to be offered", buttonIn("Settings", "Connect"));
  await closeSettings();
  // Off the ends of the selection before: a click there grabs them.
  await select(11, 19);
  await page.click(exportAndUploadButton);
  await see("the word that Fireshare is not connected", NOT_CONNECTED);
  check("it comes before Already clipped", !(await shows(page, dialog(CLIPPED))));
  await page.screenshot("not connected");
  await page.key(ESC);
  await gone("the dialog", dialog(UPLOAD));
  await page.click(exportClipButton);
  await see("Export clip to ask as before", dialog(CLIPPED));
  await page.key(ESC);
  await gone("the question", dialog(CLIPPED));
  await enterInName();
  await see("Enter in Name to ask the same", dialog(CLIPPED));
  check("an Enter held since the Name field doesn't answer", (await heldEnterStops()) && (await shows(page, dialog(CLIPPED))));
  await page.key(ESC);
  await gone("the question", dialog(CLIPPED));

  await select(30, 40);
  await enterInName();
  await until("Enter in Name to export", () => ledger().length === 2, 30_000);
  check("without Fireshare it opens no dialog and uploads nothing", !(await shows(page, dialog(UPLOAD))) && fireshare.uploads.length === 1);

  fireshare.connect = "pending";
  await openConnection();
  await page.click(buttonIn("Settings", "Connect"));
  await see("the code", connectCode("MOCK-CODE"));
  await closeSettings();
  await select(31, 39);
  await page.click(exportAndUploadButton);
  await see("the word that Fireshare is not connected yet", NOT_CONNECTED);
  fireshare.connect = "approved";
  await see("the question, once it got connected with the dialog open", dialog(CLIPPED));
  await gone("the upload dialog", dialog(UPLOAD));
  await page.click(buttonIn(CLIPPED, "Export anyway"));
  await see("the upload dialog after the answer", dialog(UPLOAD));
  await combo(page, SHIFT, TAB);
  await hint("Close", "Enter: close");
}

export default { fireshare: { games: [{ id: 7, name: "Deadlock" }], tags: [{ id: 1, name: "Nico", color: null }] }, steps } satisfies Part;
