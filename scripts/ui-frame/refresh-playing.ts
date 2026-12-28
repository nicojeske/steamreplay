// Refresh while a recording of Steam's layout plays, after footage was added to it or deleted from its start.
// `ui-check-nightcap-walk` does the same with Nightcap's, its Tracks playing.

import { rmSync } from "node:fs";
import { join } from "node:path";
import type { Part } from "../ui-check-frame.ts";
import { type Page, runDir } from "../ui-driver.ts";
import { button } from "../ui-finders.ts";
import { makeNightcap } from "../ui-nightcap.ts";
import { refreshWhilePlaying } from "../ui-refresh.ts";

async function steps(page: Page) {
  const steam = makeNightcap(join(runDir, "gamerecordings"), { chunks: 30 });
  rmSync(join(steam.dir, "nightcap.json"));
  await page.click(button("Refresh the recordings"));
  await refreshWhilePlaying(page, "Steam", "custom", steam);
}

export default { steps } satisfies Part;
