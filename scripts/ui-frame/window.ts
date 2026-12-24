// The top bar as the window's title bar: its buttons, and maximising by a double-click. Moving and
// resizing need the system's pointer, which WebDriver doesn't have.

import type { Part } from "../ui-check-frame.ts";
import { ESC } from "../ui-cutting.ts";
import { type Page, check, until } from "../ui-driver.ts";
import { button, shows, windowButtonBox, windowTitle } from "../ui-finders.ts";

async function steps(page: Page) {
  const shown = (name: string) => until(`the button ${name}`, () => shows(page, button(name)));

  await shown("Maximise");
  const boxes = await Promise.all((["Close the window", "Maximise", "Minimise"] as const).map((name) => windowButtonBox(page, name)));
  check(
    `the window's buttons fill the bar's right end: ${JSON.stringify(boxes)}`,
    boxes.every((b, i) => b.width === 44 && b.height === 36 && b.top === 0 && b.fromRight === i * 44),
  );
  await page.screenshot("window buttons");

  await page.click(button("Maximise"));
  await shown("Restore");
  await page.click(button("Restore"));
  await shown("Maximise");
  console.log("ok  the middle button maximises and restores");

  await page.doubleClick(windowTitle);
  await shown("Restore");
  await page.doubleClick(windowTitle);
  await shown("Maximise");
  console.log("ok  so does a double-click on the app's name");

  await page.click(button("Settings"));
  await until("the settings", () => shows(page, button("Close")));
  await page.key(ESC);
}

export default { steps } satisfies Part;
