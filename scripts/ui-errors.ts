// What the checks of error messages share (`ui-frame/errors.ts`, `ui-frame/errors-editor.ts`).

import { type Page, check, clipboard, ownClipboard, sleep, until, combo, CTRL, ESC } from "./ui-driver.ts";
import { dialog, goner, pageText, seer, settingsTab, themeButton } from "./ui-finders.ts";

/** What the server's answer holds and no surface may show. */
export const RAW = "Traceback";
export const broken = (status: number) => ({ status, body: `<html><title>Error</title><pre>${RAW}: boom</pre></html>` });

export function errorChecks(page: Page) {
  const see = seer(page);
  const gone = goner(page);
  const nothingRaw = async (where: string) => {
    const text = await pageText(page);
    check(`no answer and no request address shows ${where}`, !text.includes(RAW) && !text.includes("/api/"));
  };
  /** Presses `copy`, which copies `sentence` and then details with all of `details`. */
  const copies = async (where: string, copy: string, sentence: string, ...details: string[]) => {
    await see(`Copy ${where}`, copy);
    if (!ownClipboard()) return console.log(`skipped: what Copy copies ${where} needs wl-clipboard and a headless KWin`);
    await page.click(copy);
    const copied = await until(`the error ${where} on the clipboard`, () => {
      const text = clipboard("text/plain");
      return text?.startsWith(`${sentence}\n\n`) ? text : null;
    });
    check(`Copy ${where} gives the sentence and the details`, details.every((d) => copied.includes(d)));
  };
  const openSettings = async (section: string) => {
    await combo(page, CTRL, ",");
    await see("the settings", dialog("Settings"));
    await sleep(300); // They move in, and a click could hit the section next to it.
    await page.click(settingsTab(section));
  };
  const theme = async (name: "Dark" | "Light") => {
    await openSettings("General");
    await page.click(themeButton(name));
    await page.key(ESC);
    await gone("the settings", dialog("Settings"));
    await sleep(300); // They fade out.
  };
  const pictures = async (name: string) => {
    await page.screenshot(`${name} dark`);
    await theme("Light");
    await page.screenshot(`${name} light`);
    await theme("Dark");
  };
  return { see, nothingRaw, copies, openSettings, pictures };
}
