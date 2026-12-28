// "You are" in the Fireshare settings, on a server without clips: the choice, a Person who gets another name or
// goes, a server that lists nobody, and no connection.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FireshareMock } from "../fireshare-mock.ts";
import type { Part } from "../ui-check-frame.ts";
import { type Page, RECORDING_ID, check, combo, CTRL, dataDir, ESC, until } from "../ui-driver.ts";
import { buttonIn, chooseYouAre, dialog, goner, recording, recordingIsReady, seer, settingsTab, settingsText, themeButton, youAre } from "../ui-finders.ts";

const SETTINGS = dialog("Settings");
const QUESTION = "Disconnect from Fireshare?";
const stored = () => (JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")) as { youAre?: { personId: number; name: string } | null }).youAre;

async function steps(page: Page, fireshare: FireshareMock) {
  const see = seer(page);
  const gone = goner(page);
  const close = async () => {
    await page.key(ESC);
    await gone("the settings", SETTINGS);
  };
  const open = async () => {
    await combo(page, CTRL, ",");
    await see("the settings", SETTINGS);
    await page.click(settingsTab("Fireshare"));
  };
  const says = (words: string) => until(`the settings to say "${words}"`, async () => (await settingsText(page)).includes(words));
  const shown = (name: string) => until(`You are to be ${name}`, async () => (await youAre(page))?.chosen === name);
  const offers = (names: string) => until(`${names} to be offered`, async () => (await youAre(page))?.offered.join() === names);

  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  await open();
  await offers("Not set,Ana,Ben");
  check("nobody is chosen at first", (await youAre(page))?.chosen === "Not set");
  await page.screenshot("you are, not set");

  check("the server has no clip", fireshare.clips.size === 0);
  await chooseYouAre(page, "Ana");
  await until("the choice to be stored", () => stored()?.personId === 1);
  await shown("Ana");
  await close();
  await open();
  await shown("Ana");
  check("the choice is still there when the settings open again", !(await settingsText(page)).includes("no longer"));
  await close();

  fireshare.persons = [{ id: 1, name: "Anna" }, { id: 2, name: "Ben" }];
  await open();
  await shown("Anna");
  await offers("Not set,Anna,Ben");
  check("a new name on Fireshare is taken over", stored()?.name === "Anna");
  await close();

  fireshare.persons = [{ id: 2, name: "Ben" }];
  await open();
  await says("Anna is no longer a person on this Fireshare.");
  await offers("Not set,Anna,Ben");
  check("one who is gone stays chosen", (await youAre(page))?.chosen === "Anna" && stored()?.name === "Anna");
  await page.click(settingsTab("General"));
  await page.click(themeButton("Light"));
  await page.click(settingsTab("Fireshare"));
  await says("Anna is no longer");
  await page.resize(960, 600);
  await page.screenshot("you are, gone, light 960x600");
  await page.click(settingsTab("General"));
  await page.click(themeButton("Dark"));
  await page.click(settingsTab("Fireshare"));

  await close();
  const listed = fireshare.persons;
  fireshare.persons = [];
  await open();
  await says("This Fireshare lists nobody. Your lines keep the name Anna.");
  check("an empty list leaves the choice", stored()?.name === "Anna" && (await youAre(page))?.chosen === "Anna");
  await page.screenshot("you are, nobody listed");
  await close();
  fireshare.persons = listed;

  fireshare.tokenRevoked = true;
  await open();
  await says("Connect again to choose someone else.");
  const rejections = (await settingsText(page)).split("rejected the API token").length - 1;
  check(`a rejected token is said once: ${rejections}`, rejections === 1);
  await page.screenshot("you are, token rejected");
  await close();
  fireshare.tokenRevoked = false;
  await open();
  await offers("Not set,Anna,Ben");

  await page.click(buttonIn("Settings", "Disconnect"));
  await see("the question", dialog(QUESTION));
  await page.click(buttonIn(QUESTION, "Disconnect"));
  await says("Connect to Fireshare to choose someone else.");
  check("without a connection the name stays", (await youAre(page))?.chosen === "Anna");
  await page.screenshot("you are, not connected 960x600");
  await chooseYouAre(page, "Not set");
  await until("nobody to be stored", () => !stored());
  await until("the choice to be off", async () => (await youAre(page))?.off === true);
  await says("Connect to Fireshare to choose.");
  console.log("ok  without a connection it can be unset, but nobody chosen");

  // A Fireshare from before the list: its options name no Persons at all.
  fireshare.answer("GET /api/upload/token/options", { body: { default_folder: "uploads" } });
  await page.click(buttonIn("Settings", "Connect"));
  await says("This Fireshare lists nobody.");
  check("nobody listed and nobody chosen: nothing to choose", (await youAre(page))?.off === true);
  await page.screenshot("you are, older server 960x600");
}

export default { fireshare: {}, steps } satisfies Part;
