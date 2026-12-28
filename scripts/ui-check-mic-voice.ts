// A Nightcap recording's laughs come from the Mic and the Voice Track: one that is only on Other isn't found.
// Whatever the Track volumes: here Mic and Voice are off by default.
//
//   (cd src-tauri && cargo build --workspace) && node scripts/ui-check-mic-voice.ts [--visible]

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { type Page, check, dataDir, root as repo, runDir, until, withApp, withFakeOpeners } from "./ui-driver.ts";
import { highlightsText, laughsFilter, recording, recordingIsReady, shows, statusText, tab } from "./ui-finders.ts";
import { laugh, makeNightcap, pointAt } from "./ui-nightcap.ts";

const root = join(runDir, "nightcap");
let id = "";

function seed(): NodeJS.ProcessEnv {
  const sounds = { mic: laugh(10), voice: laugh(30), other: laugh(46), game: "silence" as const };
  const made = makeNightcap(root, { appid: 3_111_222_333, game: "Laughing", chunks: 20, sounds });
  id = `nightcap/bg/${basename(made.dir)}`;
  pointAt(root);
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ exportDirOverride: join(runDir, "exports"), trackVolumes: { game: 100, mic: 0, voice: 0, other: 100 } }));
  return { HOME: join(runDir, "home"), PATH: withFakeOpeners() };
}

async function steps(page: Page) {
  await until("the recording", () => shows(page, recording(id)), 30_000);
  await page.click(recording(id));
  await until("the recording", () => recordingIsReady(page), 30_000);
  await until("the laughs to be found", async () => !(await statusText(page)).includes("Finding laughs"), 120_000);
  await page.click(tab("Moments"));
  await page.click(laughsFilter);
  /** Where each laugh of the list starts. */
  const starts = await until("the laughs in the list", async () => {
    const rows = [...(await highlightsText(page)).matchAll(/#\d+\s+(\d+):(\d\d)/g)];
    return rows.length > 0 && rows.map((m) => Number(m[1]) * 60 + Number(m[2]));
  });
  await page.screenshot("laughs");
  const near = (from: number) => starts.some((s) => s >= from - 6 && s <= from + 9);
  check(`the laughs on Mic and on Voice are found: ${starts.join(", ")}`, near(10) && near(30));
  check("the one on Other isn't", !near(46));
}

// Without the laughter model no laughs are found at all.
if (existsSync(join(repo, "src-tauri/resources/models/mn10_as.onnx"))) await withApp(steps, { seed });
else console.log("--  skipped: the laughter model is missing (run `pnpm fetch-model`)");
