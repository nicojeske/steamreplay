// What the checks of the Track lanes (`ui-check-lanes*.ts`) share: seeding and opening Recordings, what their
// lanes say, an ffmpeg that takes its time, and the screenshots in both themes.

import { chmodSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { type Page, ESC, dataDir, sleep, runDir, until, withFakeOpeners } from "./ui-driver.ts";
import { type Track, analysisButton, button, recording, recordingIsOpen, recordingIsReady, settingsTab, shows, themeButton, tracks } from "./ui-finders.ts";
import { type NightcapRecording, type NightcapSpec, makeNightcap, pointAt } from "./ui-nightcap.ts";

/** The lanes from top to bottom. */
export const LANES = ["Game", "Mic", "Voice", "Other"];
/** A lane without a waveform, and one with. */
export const THIN = 18;
export const LANE = 28;

export const nightcapRoot = join(runDir, "nightcap");
export const idOf = (r: NightcapRecording) => `nightcap/bg/${basename(r.dir)}`;

const slowMark = join(runDir, "slow");

/**
 * The profile for the Recordings in `nightcapRoot`; what a `seed` returns. Its ffmpeg is the one of `slowDecodes`.
 * Without `laughs` the search for them fails at once and the moments stay the loud ones: opening a few Recordings
 * after each other, it would take more than the 4 GB a check may have.
 */
export function lanesProfile({ settings = {}, laughs = false }: { settings?: object; laughs?: boolean } = {}): NodeJS.ProcessEnv {
  pointAt(nightcapRoot);
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify({ exportDirOverride: join(runDir, "exports"), ...settings }));
  const PATH = withFakeOpeners();
  const real = (process.env.PATH ?? "").split(":").map((dir) => join(dir, "ffmpeg")).find((file) => existsSync(file));
  if (!real) throw new Error("ffmpeg is not on the PATH");
  const ffmpeg = join(PATH.split(":")[0], "ffmpeg");
  // Only the decodes of an analysis read chunks from stdin and write samples. The wait has no hold on the pipes, so a cancel ends at once.
  const cases = [
    ...(laughs ? [] : [`*aresample=16000*) echo "no laughs in this check" >&2; exit 1 ;;`]),
    `*pipe:0*f32le*) [ -e '${slowMark}' ] && sleep 2 </dev/null >/dev/null 2>&1 ;;`,
  ];
  writeFileSync(ffmpeg, `#!/bin/sh\ncase "$*" in\n${cases.join("\n")}\nesac\nexec '${real}' "$@"\n`);
  chmodSync(ffmpeg, 0o755);
  return { HOME: join(runDir, "home"), PATH };
}

/** From now on each sound that an analysis decodes takes 2 s longer, or no longer. */
export const slowDecodes = (on: boolean) => (on ? writeFileSync(slowMark, "") : rmSync(slowMark, { force: true }));

/** The lanes there are, from top to bottom. */
export const lanes = async (page: Page) => (await tracks(page)).filter((t) => LANES.includes(t.name));
export const lane = async (page: Page, name: string): Promise<Track | undefined> => (await lanes(page)).find((t) => t.name === name);

/** Opens a recording and waits for its Mix, not for its lanes. */
export async function open(page: Page, id: string) {
  // A click while the Library is read again can miss its row, which moves.
  await until("it to be the open one", async () => {
    if (!(await shows(page, recordingIsOpen(id)))) await page.click(recording(id));
    return shows(page, recordingIsOpen(id));
  });
  await until("the recording", () => recordingIsReady(page), 30_000);
}

/** Waits until no lane is being read any more; the lanes. */
export const lanesAreRead = (page: Page) =>
  until("the lanes", async () => {
    const all = await lanes(page);
    return all.length > 0 && all.every((l) => l.note !== "reading…") && all;
  }, 30_000);

/** Cancels the analysis of the Mix. Its button comes late, and is not there to click before. */
export async function cancelMix(page: Page) {
  await until("the analysis to be cancelled", async () => {
    if (await shows(page, analysisButton("Analyse again"))) return true;
    await page.click(analysisButton("Cancel")).catch(() => undefined);
    return false;
  });
}

/** A Nightcap Recording of 60 s in `nightcapRoot`, started at `hour` o'clock (UTC). */
export const makeAt = (appid: number, game: string, hour: number, over: Partial<NightcapSpec> = {}) =>
  makeNightcap(nightcapRoot, { appid, game, start: `2026-12-26T${hour}:00:00Z`, chunks: 20, ...over });

/** A loud tone during `spans` (s), else silence. */
export const during = (...spans: [number, number][]) => ({
  lavfi: `aevalsrc='0.8*sin(2*PI*300*t)*(${spans.map(([from, to]) => `between(t,${from},${to})`).join("+")})':s=48000`,
});

const STEAM = "bg_70_20261226_180000";

/** Adds one of Steam's Recordings to the run's profile: the footage of `from`, of whose sounds only the first is used. Its id. */
export function seedSteam(from: NightcapRecording) {
  const root = join(runDir, "home/.local/share/Steam");
  mkdirSync(join(root, "steamapps"), { recursive: true });
  cpSync(from.dir, join(root, "userdata/111111111/gamerecordings/video", STEAM), { recursive: true, filter: (f) => !f.endsWith("nightcap.json") });
  writeFileSync(join(root, "steamapps/appmanifest_70.acf"), `"AppState"\n{\n\t"appid"\t\t"70"\n\t"name"\t\t"Goblin Tunnels"\n}\n`);
  return `111111111/bg/${STEAM}`;
}

export const THEMES = ["Dark", "Light"] as const;

export async function setTheme(page: Page, theme: (typeof THEMES)[number]) {
  await page.click(button("Settings"));
  await page.click(settingsTab("General"));
  await page.click(themeButton(theme));
  await page.key(ESC);
}

/** Screenshots in both themes, in the usual window and the smallest, named after them with `prefix` before. */
export async function screenshotThemes(page: Page, prefix = "") {
  for (const theme of THEMES) {
    await setTheme(page, theme);
    for (const [width, height] of [[1440, 900], [960, 600]]) {
      await page.resize(width, height);
      await sleep(300);
      await page.screenshot(`${prefix}${theme} ${width}x${height}`);
    }
    await page.resize(1440, 900);
  }
}
