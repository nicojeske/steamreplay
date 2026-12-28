// The window's frame and what stands in its panels, part by part. Each file in `scripts/ui-frame/` is
// one part and is found by itself: to check something new, add a file there. Every part starts with
// the app as it was seeded, so the parts don't depend on each other, and one that fails doesn't stop the next.
//
//   (cd src-tauri && cargo build --workspace) && node scripts/ui-check-frame.ts [part…] [--visible]

import { readdirSync } from "node:fs";
import { join } from "node:path";
import { type FireshareMock, type MockOptions, mockFireshare } from "./fireshare-mock.ts";
import { type Page, withApp } from "./ui-driver.ts";

/** The default export of a part. */
export type Part =
  | { steps: (page: Page) => Promise<void> }
  /** Starts connected to a mock with this start data. */
  | { fireshare: MockOptions; steps: (page: Page, fireshare: FireshareMock) => Promise<void> };

const dir = join(import.meta.dirname, "ui-frame");
const all = readdirSync(dir).map((file) => file.replace(/\.ts$/, "")).sort();
const wanted = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const unknown = wanted.filter((name) => !all.includes(name));
if (unknown.length > 0) throw new Error(`no part ${unknown.join(", ")}; there are ${all.join(", ")}`);

await withApp(async (_, again) => {
  const failed: string[] = [];
  for (const name of wanted.length > 0 ? wanted : all) {
    const { default: part } = (await import(join(dir, `${name}.ts`))) as { default: Part };
    console.log(`-- ${name}`);
    const mock = "fireshare" in part ? await mockFireshare(part.fireshare) : undefined;
    const page = await again(mock);
    try {
      if ("fireshare" in part && mock) await part.steps(page, mock);
      else if (!("fireshare" in part)) await part.steps(page);
    } catch (e) {
      console.error(`FAILED ${name}: ${e instanceof Error ? e.message : e}`);
      // Only seen with --visible, while the person at the desktop works in another window.
      if (!(await page.js<boolean>("return document.hasFocus()").catch(() => true))) {
        console.error(`The app's window isn't the active one, where \`:focus\` matches nothing: a step with keys fails then (dialogs, clip-keys, gags, clip-loop). Run ${name} without --visible.`);
      }
      await page.screenshot(`failed ${name}`);
      failed.push(name);
    } finally {
      mock?.close();
    }
  }
  if (failed.length > 0) throw new Error(`failed parts: ${failed.join(", ")}`);
});
