// Play, Show in folder and Copy file on a kept highlight and on a running gag with a video: where the
// buttons stand, that Play hands over the right file, and what they say once the file is gone.
// "Show in folder" is only pressed for a file that is gone: else it opens your desktop's file manager.

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Part } from "../ui-check-frame.ts";
import { type Page, RECORDING_ID, check, clipboard, dataDir, openedLinks, ownClipboard, storedRecords, until, ENTER } from "../ui-driver.ts";
import {
  button,
  coveredControls,
  cutOffControls,
  fileButtons,
  focusedTitle,
  gagButton,
  gagHeader,
  goner,
  highlightRow,
  highlightRowByTitle,
  panelSize,
  recording,
  recordingIsReady,
  rowIconButton,
  seer,
  selectedHighlightRow,
  showIgnoredBox,
  themeButton,
  toast,
} from "../ui-finders.ts";

const [FIRST, SECOND] = ["First seeded moment", "Second seeded moment"];
const GAG = "The hat";
const [PLAY, SHOW, COPY] = ["Play in the video player", "Show in folder", "Copy file"];
/** What `fileButtons` says while these rows, from the top, are the only ones with the buttons. */
const only = (...titles: string[]) => titles.map((title) => `${title}: ${PLAY}, ${SHOW}, ${COPY}`).join();

/** Groups both suggestions in a gag. Written to the file, as they are closer together than a gather run may group. */
function addGag() {
  const file = join(dataDir, "highlights", `${RECORDING_ID.replaceAll("/", "__")}.highlights.json`);
  const stored = JSON.parse(readFileSync(file, "utf8")) as { records: { id: string }[] };
  const gag = { id: "g1", title: GAG, reason: "It comes back.", members: stored.records.map((r) => r.id), model: "ui-check", createdAt: "2026-12-24T12:00:00Z" };
  writeFileSync(file, JSON.stringify({ ...stored, gags: [gag], gagsMade: 1 }));
}

const opened = () => (existsSync(openedLinks) ? readFileSync(openedLinks, "utf8").trim().split("\n") : []);

async function steps(page: Page) {
  const see = seer(page);
  const select = async (title: string) => {
    await page.click(highlightRow(title));
    await until(`${title} to be selected`, async () => (await selectedHighlightRow(page))?.title === title);
  };
  const keep = async (title: string) => {
    await select(title);
    await page.key("a");
    await until("the picker", () => focusedTitle(page));
    await page.key(ENTER);
    await until(`${title} to be kept`, async () => (await highlightRowByTitle(page, title))?.status === "kept", 30_000);
  };
  /** Presses each button that `named` finds: with `file` there, then away, when an error says what could not be done with `it`. */
  const tryButtons = async (named: (name: string) => string, file: string, it: string, copied: string) => {
    const before = opened().length;
    await page.click(named(PLAY));
    await until("the video player to open", () => opened().length > before);
    check(`Play opens ${file.slice(file.lastIndexOf("/") + 1)}`, opened().slice(before).join() === file);
    if (ownClipboard()) {
      await page.click(named(COPY));
      await see("the toast", toast(copied));
      await until("the file on the clipboard", () => clipboard("text/uri-list")?.split("\r\n").map((uri) => fileURLToPath(uri)).join() === file);
      console.log("ok  Copy file puts the file on the clipboard");
    }
    renameSync(file, `${file}.away`);
    for (const [name, what] of [[PLAY, `play ${it}`], [SHOW, `show ${it} in its folder`], [COPY, `copy ${it}`]] as const) {
      const gone = `Could not ${what}: The file is gone, or its drive is not connected.`;
      await page.click(named(name));
      await see(`the error of ${name}`, toast(gone));
      if (name === PLAY) await page.screenshot("file gone");
      await goner(page)("the error", toast(gone));
    }
    check("with the file gone each button says so, and nothing opens", opened().length === before + 1);
    renameSync(`${file}.away`, file);
  };

  addGag();
  await page.click(recording(RECORDING_ID));
  await until("the recording", () => recordingIsReady(page));
  await select(FIRST);
  check("a pending suggestion has no file buttons", (await fileButtons(page)).length === 0);
  await page.click(gagHeader(GAG));
  await see("the gag's buttons", gagButton(GAG, "Rename"));
  check("nor has a gag without a video", (await fileButtons(page)).length === 0);

  await keep(FIRST);
  await keep(SECOND);
  await select(FIRST);
  check("a kept highlight has them while it is selected, and only there", (await fileButtons(page)).join() === only(FIRST));
  const clip = storedRecords().find((r) => r.title === FIRST)?.clip;
  if (!clip) throw new Error("the kept highlight has no clip");
  await tryButtons((name) => rowIconButton(FIRST, name), clip, `“${FIRST}”`, "Clip copied");

  await page.click(gagHeader(GAG));
  await page.click(gagButton(GAG, "Make video"));
  await see("the gag's Play", gagButton(GAG, PLAY));
  check("a gag with a video has them, beside the row that is still selected", (await fileButtons(page)).join() === only(GAG, FIRST));
  const video = clip.replace(/[^.]+\.mp4$/, "g1.mp4");
  await tryButtons((name) => gagButton(GAG, name), video, `the video of “${GAG}”`, "Video copied");

  await page.resize(960, 600);
  await until("the narrowest right column", async () => (await panelSize(page, "Highlights and Moments"))?.width === 300);
  for (const theme of ["Dark", "Light"] as const) {
    await page.click(button("Settings"));
    await page.click(themeButton(theme));
    await page.click(button("Close"));
    await select(SECOND);
    await page.click(gagHeader(GAG));
    check("the highlight and the gag have their buttons", (await fileButtons(page)).join() === only(GAG, SECOND));
    const missed = [...(await cutOffControls(page)), ...(await coveredControls(page, "Highlights and Moments"))];
    check(`they fit at 300 px in ${theme}${missed.length > 0 ? `: ${missed.join(", ")}` : ""}`, missed.length === 0);
    await page.screenshot(`300 px ${theme}`);
  }

  await page.click(showIgnoredBox);
  await page.click(rowIconButton(SECOND, "Un-approve"));
  await until("the row to be ignored", async () => (await highlightRowByTitle(page, SECOND))?.status === "ignored");
  check("an ignored one has none", (await fileButtons(page)).join() === only(GAG));
  await page.click(gagHeader(GAG));
  await see("the note that the video is out of date", gagHeader(GAG, "Video out of date"));
  await page.click(gagButton(GAG, PLAY));
  await until("the video to open again", () => opened().at(-1) === video && opened().length === 3);
  console.log("ok  a video that is out of date still plays, and the note stays");
}

export default { steps } satisfies Part;
