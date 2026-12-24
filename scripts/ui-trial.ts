// Keeps the real debug app open on a made-up library and runs step scripts sent to it, so that an
// agent can walk through the app and look after each step. For one scripted check, see `ui-check.ts`.
//
//   (cd src-tauri && cargo build --workspace) && TMPDIR=/var/tmp node scripts/ui-trial.ts --visible
//   curl -s --data-binary @- http://127.0.0.1:4999/ <<'JS'
//   await page.click(tab("Highlights")); await shot("highlights"); log(await highlightRows(page));
//   JS
//
// A step is the body of an async function; what it `log`s comes back, and a thrown error as "ERROR …".
// A step that takes screenshots ends with "shots: <file>", all of them tiled in one picture.
// Ctrl+C or SIGTERM ends the app, the mock and the helpers and deletes the run folder; `--keep` keeps it.

import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { join } from "node:path";
import { mockFireshare } from "./fireshare-mock.ts";
import { Page, root, runDir, sleep, storedRecords, until, withApp, keyCode } from "./ui-driver.ts";
import * as finders from "./ui-finders.ts";
import { MAIN_RECORDING, openedLinks, seedTrialLibrary } from "./ui-trial-library.ts";

const PORT = 4999;
const PEOPLE = ["Ana", "Ben", "Cem", "Dora", "Emil", "Finn", "Gül", "Hans-Peter", "Ida", "Jonas", "Kim"];

const fireshare = await mockFireshare({
  games: [{ id: 7, name: "Goblin Tunnels" }, { id: 8, name: "Kart Chaos" }, { id: 9, name: "Quiet Fishing" }],
  tags: PEOPLE.map((name, i) => ({ id: 11 + i, name, color: ["#ff5500", "#0088ff", null, "#22aa55"][i % 4] })),
  persons: PEOPLE.slice(0, 4).map((name, i) => ({ id: i + 1, name })),
});

let page: Page;
/** Scripted answers of the current step; they end with it, so a step that fails leaves none behind. */
const scripted: (() => void)[] = [];

/** The screenshots of the current step, so that a step that fails never shows an older one. */
const shots: string[] = [];
let sheets = 0;

/** One picture of `files`, two side by side; the files themselves without ImageMagick. */
function sheet(files: string[]): string {
  if (files.length === 1) return files[0];
  const out = join(runDir, `sheet-${++sheets}.png`);
  try {
    execFileSync("montage", [...files, "-tile", "2x", "-geometry", "1000x+4+4", "-depth", "8", out], { timeout: 20_000, stdio: "pipe" });
    return out;
  } catch (e) {
    return `${files.join(" ")} (not tiled: ${e instanceof Error ? e.message.split("\n")[0] : e})`;
  }
}

const press = (values: string[]) => [...values.map((value) => ({ type: "keyDown", value })), ...[...values].reverse().map((value) => ({ type: "keyUp", value }))];

/** A trial runs for an hour on someone's desk, and the made-up tone is loud. `key("m")` turns the sound on, with a recording open. */
const mute = () => page.js(`return import("/src/state/ui.ts").then((m) => { m.useUi.getState().set({ muted: true }); return true; })`);

const helpers = {
  fireshare,
  sleep,
  until,
  storedRecords: (recording = MAIN_RECORDING) => storedRecords(recording),
  openedLinks,
  MAIN_RECORDING,
  /** Like `fireshare.answer`, but only until the step ends. */
  answer: (...args: Parameters<typeof fireshare.answer>) => {
    const end = fireshare.answer(...args);
    scripted.push(end);
    return end;
  },
  /** `key("Ctrl+e")`, `key("n")`, `key("Enter")`. */
  key: (combo: string) => page.perform({ type: "key", id: "keys", actions: press((combo === "+" ? ["+"] : combo.split("+")).map(keyCode)) }),
  type: (words: string) => page.perform({ type: "key", id: "keys", actions: [...words].flatMap((c) => press([c])) }),
  /** Clicks at a point, or drags to another: `mouse(400, 700, { to: [500, 700] })`. For the canvas lanes. */
  mouse: (x: number, y: number, { to, button = 0 }: { to?: [number, number]; button?: number } = {}) => {
    const move = (px: number, py: number) => ({ type: "pointerMove", x: Math.round(px), y: Math.round(py), duration: 200 });
    const drag = to ? [move((x + to[0]) / 2, (y + to[1]) / 2), move(...to)] : [];
    return page.perform({ type: "pointer", id: "mouse", actions: [move(x, y), { type: "pointerDown", button }, ...drag, { type: "pointerUp", button }] });
  },
  text: (selector = "body") => page.js<string | null>(`return document.querySelector(arguments[0])?.innerText ?? null`, selector),
  toasts: () => finders.toastTexts(page),
  shot: async (name: string) => void shots.push(await page.screenshot(name)),
  /** Opens a section of the settings and returns what it says: `await settings("Fireshare")`. */
  settings: async (section: string) => {
    if (!(await finders.shows(page, finders.dialog("Settings")))) await page.click(finders.button("Settings"));
    await page.click(finders.settingsTab(section));
    await until(`the settings of ${section}`, () => finders.shows(page, finders.settingsSection(section)));
    return finders.settingsText(page);
  },
  /** Closes and reopens the app on the same profile, muted again. */
  restart: async () => {
    await page.close();
    page = await Page.open();
    await mute();
  },
  // What a person sees, by the names in `ui-finders.ts`: `page.click(highlightRow("…"))`.
  ...finders,
};

const AsyncFunction = (async () => {}).constructor as new (...args: string[]) => (...args: unknown[]) => Promise<void>;

async function run(step: string): Promise<string> {
  const out: string[] = [];
  const log = (...values: unknown[]) => out.push(values.map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join(" "));
  // `page` is the driver at the start of the step; after `restart()`, use it in the next one.
  const names = { ...helpers, page, log };
  try {
    await new AsyncFunction(...Object.keys(names), step)(...Object.values(names));
  } catch (e) {
    out.push(`ERROR ${e instanceof Error ? e.message : e}`);
  } finally {
    for (const end of scripted.splice(0)) end();
  }
  const taken = shots.splice(0);
  if (taken.length > 0) out.push(`shots: ${sheet(taken)}`);
  return `${out.join("\n")}\n`;
}

await withApp(
  async (opened) => {
    page = opened;
    await mute();
    let last: Promise<unknown> = Promise.resolve();
    const server = createServer(async (req, res) => {
      let step = "";
      for await (const chunk of req) step += chunk;
      const mine = last.then(() => run(step)); // One step at a time: they share the pointer and the keys.
      last = mine;
      res.end(await mine);
    });
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(PORT, "127.0.0.1", resolve));
    console.log(`ready: send steps to http://127.0.0.1:${PORT}/ (screenshots in ${runDir}, app from ${root})`);
    await new Promise(() => {}); // Until a signal.
  },
  { fireshare, seed: seedTrialLibrary, discard: !process.argv.includes("--keep") },
);
