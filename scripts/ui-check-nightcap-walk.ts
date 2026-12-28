// Nightcap's recordings: the Track sliders leave Space to the player once they are closed, have no ring around
// the panel and only call volumes "changed" that differ from the saved defaults; and a Refresh while one plays
// goes on at the same footage.
//
//   (cd src-tauri && cargo build --workspace) && node scripts/ui-check-nightcap-walk.ts [--visible]

import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { type Page, check, dataDir, ESC, KEYS, runDir, until, withApp, withFakeOpeners } from "./ui-driver.ts";
import { button, focusTrackSlider, recording, recordingIsReady, shows, trackPanelOutline, trackSlider, videoStandsStill } from "./ui-finders.ts";
import { type NightcapRecording, makeNightcap, pointAt } from "./ui-nightcap.ts";
import { refreshWhilePlaying } from "./ui-refresh.ts";

const root = join(runDir, "nightcap");
let first: NightcapRecording;
let second: NightcapRecording;
const idOf = (r: NightcapRecording) => `nightcap/bg/${basename(r.dir)}`;

function seed(): NodeJS.ProcessEnv {
  first = makeNightcap(root, { appid: 10, start: "2026-12-26T18:00:00Z", chunks: 30 });
  second = makeNightcap(root, { appid: 20, start: "2026-12-26T19:00:00Z", chunks: 30 });
  pointAt(root);
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ exportDirOverride: join(runDir, "exports") }));
  return { HOME: join(runDir, "home"), PATH: withFakeOpeners() };
}

async function steps(page: Page) {
  const open = async (r: NightcapRecording) => {
    await page.click(recording(idOf(r)));
    await until("the recording", () => recordingIsReady(page), 60_000);
  };
  const sliders = () => shows(page, trackSlider("Game"));
  const closed = async (how: string) => {
    await until("the sliders to close", async () => !(await sliders()));
    await page.key(" ");
    await until(`Space to play after ${how}`, async () => !(await videoStandsStill(page)), 10_000);
    check(`after ${how}, Space plays and the sliders stay closed`, !(await sliders()));
    await page.key("k");
    await until("the video to stop", () => videoStandsStill(page));
  };

  await until("the recordings", () => shows(page, recording(idOf(first))), 30_000);
  await open(first);
  const trigger = button("Track volumes");
  // A key first: that is when a ring shows on whatever gets the focus.
  await page.key(KEYS.Right);
  await page.click(trigger);
  await until("the sliders", sliders);
  const ring = await trackPanelOutline(page);
  await page.screenshot("sliders after a key");
  check(`no ring around the panel: ${ring}`, ring === "none");
  await page.click(trigger);
  await closed("a second click");
  await page.click(trigger);
  await until("the sliders", sliders);
  await page.key(ESC);
  await closed("Esc");

  await page.click(trigger);
  await focusTrackSlider(page, "Game");
  await page.key(KEYS.Home);
  await page.click(button("Save as default"));
  await page.key(ESC);
  await open(second);
  await until("the next Recording to open with the defaults, not called changed", () => shows(page, button("Track volumes")), 10_000);
  await page.click(button("Track volumes"));
  await focusTrackSlider(page, "Game");
  await page.key(KEYS.End);
  await page.key(ESC);
  await until("another volume than the default to be called changed", () => shows(page, button("Track volumes (changed)")), 10_000);

  await refreshWhilePlaying(page, "Nightcap, its Tracks playing", "nightcap", second);
}

await withApp(steps, { seed });
