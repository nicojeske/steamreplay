// The window's frame and what stands in its panels, part by part. Each file in `scripts/ui-frame/` is
// one part and is found by itself: to check something new, add a file there. Every part starts with
// the app as it was seeded, so the parts don't depend on each other.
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
  for (const name of wanted.length > 0 ? wanted : all) {
    const { default: part } = (await import(join(dir, `${name}.ts`))) as { default: Part };
    console.log(`-- ${name}`);
    if ("fireshare" in part) {
      const mock = await mockFireshare(part.fireshare);
      try {
        await part.steps(await again(mock), mock);
      } finally {
        mock.close();
      }
    } else await part.steps(await again());
  }
});
