// Connecting Fireshare through the browser: the wait outlives the settings, its end is a toast while
// they are closed, and Disconnect asks first.

import { existsSync, readFileSync } from "node:fs";
import type { FireshareMock } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, RECORDING_ID, check, openedLinks, until, combo, sleep, CTRL, ESC } from "../ui-driver.ts";
import { buttonIn, connectCode, dialog, dialogSaying, goner, pasteTokenHeading, recording, recordingIsReady, seer, serverField, settingsTab, settingsText, shows, themeButton, toast, toastTexts } from "../ui-finders.ts";

const SETTINGS = dialog("Settings");
const QUESTION = "Disconnect from Fireshare?";
const CODE = connectCode("MOCK-CODE");
const REVOKE = "DELETE /api/upload/token";
const POLL = "POST /api/connect/token";

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  const gone = goner(page);
  const settingsSay = (words: string) => until(`the settings to say "${words}"`, async () => (await settingsText(page)).includes(words));
  const openSettings = async () => {
    await combo(page, CTRL, ",");
    await see("the settings", SETTINGS);
  };
  const closeSettings = async () => {
    await page.key(ESC);
    await gone("the settings", SETTINGS);
  };
  const connect = async () => {
    fireshare.connect = "pending";
    await page.click(buttonIn("Settings", "Connect"));
    await see("the code", CODE);
  };
  /** The app asks the server again and again, so it still waits. */
  const stillWaits = async () => {
    const polls = fireshare.requestsTo(POLL).length;
    await until("the app to ask again", () => fireshare.requestsTo(POLL).length > polls + 1);
  };
  const linksOpened = () => (existsSync(openedLinks) ? readFileSync(openedLinks, "utf8").trim().split("\n").filter((l) => l.includes("MOCK-CODE")).length : 0);

  // The shortcuts work once the app has loaded.
  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  await openSettings();
  await page.click(settingsTab("Fireshare"));
  await settingsSay("Connected as ui-check.");

  await page.click(buttonIn("Settings", "Disconnect"));
  await see("the question to name the server", dialogSaying(QUESTION, fireshare.url));
  await sleep(300); // It fades in.
  await page.screenshot("disconnect question");
  await page.key(ESC);
  await gone("the question", dialog(QUESTION));
  check("Esc closes only the question", await shows(page, SETTINGS));
  await page.click(buttonIn("Settings", "Disconnect"));
  await page.click(buttonIn(QUESTION, "Cancel"));
  await gone("the question", dialog(QUESTION));
  check("nothing happened to the token so far", fireshare.requestsTo(REVOKE).length === 0 && (await settingsText(page)).includes("Connected as"));
  await page.click(buttonIn("Settings", "Disconnect"));
  await page.click(buttonIn(QUESTION, "Disconnect"));
  await see("Connect to be offered", buttonIn("Settings", "Connect"));
  check("the token is deleted once, after the answer", fireshare.requestsTo(REVOKE).length === 1);

  const links = linksOpened();
  await connect();
  await until("the page to be opened in the browser", () => linksOpened() === links + 1);
  await closeSettings();
  await stillWaits();
  check("closing the settings leaves the wait running, without a toast", (await toastTexts(page)).length === 0);
  await openSettings();
  await page.click(settingsTab("Fireshare"));
  await see("the code again", CODE);
  await page.screenshot("code after reopening");
  await page.click(buttonIn("Settings", "Open again"));
  await until("Open again to open it", () => linksOpened() === links + 2);
  await page.click(buttonIn("Settings", "Cancel"));
  await gone("the code", CODE);
  const polls = fireshare.requestsTo(POLL).length;
  await sleep(2_500);
  check("Cancel ends the wait", fireshare.requestsTo(POLL).length === polls && (await shows(page, buttonIn("Settings", "Connect"))));

  await connect();
  fireshare.connect = "denied";
  await settingsSay("The connection was denied in Fireshare.");
  check("a denial shows in the open settings, without a toast", (await toastTexts(page)).length === 0);
  for (const [decision, sentence] of [["denied", "The connection was denied in Fireshare."], ["expired", "The code expired before it was approved. Click Connect again."]] as const) {
    await connect();
    await closeSettings();
    fireshare.connect = decision;
    await see(`a toast that it was ${decision}`, toast(sentence));
    await page.screenshot(`${decision} toast`);
    await openSettings();
    await page.click(settingsTab("Fireshare"));
    await see("Connect to be offered", buttonIn("Settings", "Connect"));
  }

  await connect();
  await closeSettings();
  fireshare.connect = "approved";
  await see("a toast that it is connected", toast("Connected to Fireshare as ui-check"));
  await page.screenshot("connected toast");
  await openSettings();
  await page.click(settingsTab("Fireshare"));
  await settingsSay("Connected as ui-check.");

  await page.click(settingsTab("General"));
  await page.click(themeButton("Light"));
  await page.click(settingsTab("Fireshare"));
  await page.resize(960, 600);
  await page.click(buttonIn("Settings", "Disconnect"));
  await see("the question", dialog(QUESTION));
  await sleep(300); // It fades in.
  await page.screenshot("disconnect question light 960x600");
  await page.key(ESC);
  await gone("the question", dialog(QUESTION));

  // Another address saved by hand, without a token for it.
  await page.click(serverField);
  for (const letter of "/other") await page.key(letter);
  await page.click(pasteTokenHeading);
  await page.click(buttonIn("Settings", "Save"));
  await gone("Disconnect", buttonIn("Settings", "Disconnect"));
  await see("Connect to be offered", buttonIn("Settings", "Connect"));
  await sleep(500);
  const asked = fireshare.requests.filter((r) => r.path.startsWith("/other")).map((r) => `${r.method} ${r.path}`);
  check(`the other address never gets the stored token: ${asked}`, asked.length === 0);
}

export default { fireshare: {}, steps } satisfies Part;
