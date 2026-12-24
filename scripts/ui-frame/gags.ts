// Naming a running gag, and starting one from a suggestion and from a kept highlight.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Part } from "../ui-check-frame.ts";
import { type Page, ENTER, ESC, RECORDING_ID, check, dataDir, storedRecords, until } from "../ui-driver.ts";
import {
  button,
  chooseGag,
  coveredControls,
  cutOffControls,
  focusedTitle,
  gagButton,
  gagChoices,
  gagHeader,
  gagNameField,
  goner,
  highlightRow,
  highlightRowByTitle,
  namingGagButton,
  panelSize,
  recording,
  recordingIsReady,
  rowButton,
  seer,
  selectedHighlightRow,
  themeButton,
  toastButton,
} from "../ui-finders.ts";

const [FIRST, SECOND] = ["First seeded moment", "Second seeded moment"];
const [ADD, NEW] = ["Add to a gag…", "New gag…"];

type StoredGag = { id: string; title: string; reason: string; members: string[]; model: string };

function storedGags(): StoredGag[] {
  const file = join(dataDir, "highlights", `${RECORDING_ID.replaceAll("/", "__")}.highlights.json`);
  return (JSON.parse(readFileSync(file, "utf8")) as { gags?: StoredGag[] }).gags ?? [];
}

const storedTitles = () => storedGags().map((g) => g.title).join();

async function steps(page: Page) {
  const see = seer(page);
  const select = async (title: string) => {
    await page.click(highlightRow(title));
    await until(`${title} to be selected`, async () => (await selectedHighlightRow(page))?.title === title);
  };
  /** Types `name` over the one in the open name field, which is all marked. */
  const typeName = async (name: string) => {
    for (const letter of name) await page.key(letter);
    await until(`“${name}” in the field`, async () => (await gagNameField(page)) === name);
  };
  const rename = async (title: string, name: string) => {
    await page.click(gagHeader(title));
    await page.click(gagButton(title, "Rename"));
    await until("the name field", async () => (await gagNameField(page)) === title);
    await typeName(name);
  };
  const fits = async (what: string) => {
    const missed = [...(await cutOffControls(page)), ...(await coveredControls(page, "Highlights and Moments"))];
    check(`${what} fits${missed.length > 0 ? `: ${missed.join(", ")}` : ""}`, missed.length === 0);
    await page.screenshot(what);
  };

  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));

  await select(FIRST);
  check("a suggestion offers a new gag in a recording without one", (await gagChoices(page))?.join() === `${ADD},${NEW}`);
  await chooseGag(page, NEW);
  await until("its name field", async () => (await gagNameField(page)) === FIRST);
  const [started] = storedGags();
  check("it is stored with this one member, as made by a person", started.members.length === 1 && started.model === "person" && started.reason === "");
  await typeName("Nope");
  await page.key(ESC);
  await see("the gag, selected, with its first name", `${gagHeader(FIRST)}[@aria-current="true"]`);
  check("Esc keeps the gag with the record's title", storedTitles() === FIRST);

  await rename(FIRST, "The hat");
  await select(SECOND);
  await see("the new name", gagHeader("The hat"));
  check("a click elsewhere saves the name and still selects", storedTitles() === "The hat");
  await rename("The hat", "The big hat");
  await page.key(ENTER);
  await see("the name saved with Enter", gagHeader("The big hat"));
  check("Enter saves it", storedTitles() === "The big hat");
  await rename("The big hat", " ");
  await page.click(highlightRow(SECOND));
  await see("the name as it was", gagHeader("The big hat"));
  check("a blank name changes nothing", storedTitles() === "The big hat");

  // One click on Delete leaves the field and deletes; Undo brings back the name just typed.
  await rename("The big hat", "The best hat");
  await page.click(namingGagButton("Delete the running gag (its members stay)"));
  await page.click(toastButton("Deleted running gag “The best hat”", "Undo"));
  await see("the gag again", gagHeader("The best hat"));
  check("Undo of a delete brings the gag back with its last name", storedTitles() === "The best hat");

  await select(SECOND);
  await page.key("a");
  await until("the picker", () => focusedTitle(page));
  await page.key(ENTER);
  await until("the second to be kept", async () => (await highlightRowByTitle(page, SECOND))?.status === "kept", 30_000);
  await select(SECOND);
  check("a kept highlight offers the gags and a new one", (await gagChoices(page))?.join() === `${ADD},The best hat,${NEW}`);

  await page.resize(960, 600);
  await until("the narrowest right column", async () => (await panelSize(page, "Highlights and Moments"))?.width === 300);
  for (const theme of ["Dark", "Light"] as const) {
    await page.click(button("Settings"));
    await page.click(themeButton(theme));
    await page.click(button("Close"));
    await select(SECOND);
    await fits(`kept row at 300 px ${theme}`);
    await page.click(gagHeader("The best hat"));
    await page.click(gagButton("The best hat", "Rename"));
    await until("the name field", async () => (await gagNameField(page)) !== null);
    await fits(`name field at 300 px ${theme}`);
    await page.key(ESC);
    await see("the title again", gagHeader("The best hat"));
  }

  await select(SECOND);
  await chooseGag(page, NEW);
  await until("its name field", async () => (await gagNameField(page)) === SECOND);
  await typeName("The coat");
  await page.key(ENTER);
  await see("the second gag", gagHeader("The coat", "1/1 kept"));
  await select(SECOND);
  check("a record in a gag can't start another one", (await gagChoices(page)) === null);

  await select(FIRST);
  await page.click(rowButton(FIRST, "Take out"));
  await until("the picker of the record taken out", async () => (await gagChoices(page))?.join() === `${ADD},The best hat,The coat,${NEW}`);
  await see("the gag without members", gagHeader("The best hat", "0/0 kept"));
  await chooseGag(page, "The coat");
  await see("the new gag with both", gagHeader("The coat", "1/2 kept"));
  await page.click(rowButton(FIRST, "Ignore"));
  await until("the first to be ignored", () => storedRecords().find((r) => r.title === FIRST)?.status === "ignored");
  await see("the gag that still counts it", gagHeader("The coat", "1/2 kept"));
  await select(SECOND);
  await page.click(rowButton(SECOND, "Un-approve"));
  await goner(page)("the gag, all of whose members are ignored,", gagHeader("The coat"));
  check("ignoring and un-approving leave the members in it", storedGags().find((g) => g.title === "The coat")?.members.length === 2);
}

export default { steps } satisfies Part;
