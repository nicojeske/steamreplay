// Starts the real debug app on a synthetic recording, away from the user's profile, and drives it
// over WebDriver. For checks such as `ui-check.ts` and `ui-check-fireshare.ts`; see research/ui-driving.md (issue #43).
//
// Linux only. Needs the debug build (`cargo build --workspace` in src-tauri), ffmpeg, tauri-driver,
// WebKitWebDriver, and kwin_wayland or Xvfb for the headless display. With `--visible` the app opens
// on the current display instead (with `--slow` paused after each action), with a pointer and key captions drawn into the page.
// Everything a run writes, screenshots included, is in one temp folder that it prints and leaves behind.

import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FireshareMock } from "./fireshare-mock.ts";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const bin = (name: string) => join(root, "src-tauri/target/debug", name);
/** The debug app loads this address (`devUrl` in tauri.conf.json). */
const VITE_PORT = 1420;
const DRIVER_PORT = 4544;
const NATIVE_PORT = 4545;
/** Shown to a person: on their display, with the pointer and the keys drawn. */
const VISIBLE = process.argv.includes("--visible");
/** With `--slow` as well: the pause after each action, and how long the drawn pointer takes to a target (ms). */
const PACE_MS = process.argv.includes("--slow") ? 700 : 0;
const DISPLAY_SIZE = { width: 1440, height: 900 };

const SESSION = "bg_1445790_20261015_210120";
export const RECORDING_ID = `custom/bg/${SESSION}`;
const LENGTH_S = 60;

const RUN_PREFIX = "steamreplay-ui-";
/** How long the folder of a run that failed or was kept stays before the next run deletes it. */
const KEEP_RUNS_MS = 2 * 24 * 60 * 60 * 1000;
/** Everything this run writes. `TMPDIR` moves it; `/tmp` is often in RAM. */
export const runDir = mkdtempSync(join(tmpdir(), RUN_PREFIX));
/**
 * Where the app and the CLI keep their files in this run, instead of the user's folders. `XDG_CONFIG_HOME` is
 * also where Nightcap says where its recordings are: the user's own must never show up in a run.
 */
export const profile = { XDG_DATA_HOME: join(runDir, "data"), XDG_CACHE_HOME: join(runDir, "cache"), XDG_CONFIG_HOME: join(runDir, "config") };
export const dataDir = join(profile.XDG_DATA_HOME, "de.steamreplay.app");
const children: ChildProcess[] = [];

/** WebDriver's codes for keys without a character. */
export const KEYS: Readonly<Record<string, string>> = {
  ...{ Enter: "\uE007", Esc: "\uE00C", Tab: "\uE004", Del: "\uE017", Back: "\uE003", Space: " " },
  ...{ Home: "\uE011", End: "\uE010", PageUp: "\uE00E", PageDown: "\uE00F" },
  ...{ Left: "\uE012", Up: "\uE013", Right: "\uE014", Down: "\uE015", Ctrl: "\uE009", Shift: "\uE008", Alt: "\uE00A" },
};
export const { Ctrl: CTRL, Shift: SHIFT, Esc: ESC, Enter: ENTER, Tab: TAB, Del: DELETE, Alt: ALT } = KEYS;

/** The code of a key by its name in `KEYS`, or the character itself. WebDriver's own message for a wrong one names no key. */
export function keyCode(name: string): string {
  if (Object.hasOwn(KEYS, name)) return KEYS[name];
  if ([...name].length === 1) return name;
  throw new Error(`no key "${name}"; there are ${Object.keys(KEYS).join(", ")}, and single characters`);
}

/** Holds `keys` down together, in this order. */
export const combo = (page: Page, ...keys: string[]) =>
  page.perform({
    type: "key",
    id: "keys",
    actions: [...keys.map((value) => ({ type: "keyDown", value })), ...[...keys].reverse().map((value) => ({ type: "keyUp", value }))],
  });

/** Types `text` in one go, the letters as close together as the engine takes them. */
export const typeAtOnce = (page: Page, text: string) =>
  page.perform({ type: "key", id: "keys", actions: [...text].flatMap((value) => [{ type: "keyDown", value }, { type: "keyUp", value }]) });

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function until<T>(what: string, probe: () => Promise<T | null | undefined | false> | T | null | undefined | false, timeoutMs = 15_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const got = await probe();
    if (got) return got;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

const listening = (port: number) =>
  new Promise<boolean>((resolve) => {
    const s = connect({ port, host: "localhost" });
    s.once("connect", () => (s.destroy(), resolve(true)));
    s.once("error", () => resolve(false));
  });

/** Starts a helper in its own process group, with its output in `<name>.log`. */
function start(name: string, cmd: string, args: string[], env: NodeJS.ProcessEnv = process.env): ChildProcess {
  const log = openSync(join(runDir, `${name}.log`), "a");
  const child = spawn(cmd, args, { cwd: root, env, detached: true, stdio: ["ignore", log, log] });
  child.on("error", (e) => console.error(`${name}: ${e.message}`));
  children.push(child);
  return child;
}

function stopAll() {
  for (const c of children.reverse()) {
    try {
      if (c.pid) process.kill(-c.pid, "SIGTERM");
    } catch {
      // Already gone.
    }
  }
}

/** The links the app tried to open in the browser, one per line. */
export const openedLinks = join(runDir, "opened.log");

/** Stands in for the programs that open links, so nothing opens on the user's desktop; returns the `PATH` that has them. */
export function withFakeOpeners(): string {
  const dir = join(runDir, "bin");
  mkdirSync(dir);
  for (const name of ["xdg-open", "gio", "gnome-open", "kde-open", "kde-open5", "kde-open6", "wslview"]) {
    writeFileSync(join(dir, name), `#!/bin/sh\necho "$*" >> '${openedLinks}'\n`);
    chmodSync(join(dir, name), 0o755);
  }
  return `${dir}:${process.env.PATH}`;
}

/** Fills the profile before the app starts; returns env the app gets on top. For a library other than the default one. */
export type Seed = (fireshare: FireshareMock | undefined) => NodeJS.ProcessEnv;

/** Makes the recording in `dir` one that was finished an hour ago. While its manifest is new it counts as being written, and its newest chunk is left out. */
export function finished(dir: string) {
  const at = Date.now() / 1000 - 3600;
  utimesSync(join(dir, "session.mpd"), at, at);
}

/** A `gamerecordings` folder with one recording in Steam's layout: test picture, tone with a loud part. */
function seedOneRecording(fireshare: FireshareMock | undefined): NodeJS.ProcessEnv {
  const recordings = join(runDir, "gamerecordings");
  const dir = join(recordings, "video", SESSION);
  mkdirSync(dir, { recursive: true });
  // ffmpeg's dash muxer, as in `speech_recording()` of the CLI tests.
  execFileSync("ffmpeg", [
    ..."-hide_banner -nostdin -v error".split(" "),
    ...["-f", "lavfi", "-i", `testsrc2=size=1280x720:rate=30:duration=${LENGTH_S}`],
    ...["-f", "lavfi", "-i", `sine=frequency=440:sample_rate=48000:duration=${LENGTH_S}`],
    ...["-af", "volume='if(between(t,20,24),1,0.05)':eval=frame"],
    ..."-c:v libx264 -preset ultrafast -g 90 -keyint_min 90 -sc_threshold 0 -pix_fmt yuv420p -c:a aac -ac 2".split(" "),
    ..."-f dash -seg_duration 3 -use_template 1 -use_timeline 0".split(" "),
    ...["-init_seg_name", "init-stream$RepresentationID$.m4s"],
    ...["-media_seg_name", "chunk-stream$RepresentationID$-$Number%05d$.m4s"],
    join(dir, "session.mpd"),
  ]);
  finished(dir);
  mkdirSync(dataDir, { recursive: true });
  const settings = {
    recordingsRootOverride: recordings,
    exportDirOverride: join(runDir, "exports"),
    ...(fireshare && { fireshareUrl: fireshare.url, fireshareToken: fireshare.token }),
  };
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify(settings));

  // Through the CLI, so the highlights file is what the app really gets.
  const suggestion = (startS: number, endS: number, title: string) => ({ startS, endS, kind: "funny", title, reason: "Seeded by ui-check", rank: 4 });
  execFileSync(bin("steamreplay-cli"), ["highlights", "suggest", "--recording", RECORDING_ID, "--model", "ui-check"], {
    input: JSON.stringify([suggestion(5, 12, "First seeded moment"), suggestion(18, 26, "Second seeded moment")]),
    env: { ...process.env, ...profile },
  });
  return { PATH: withFakeOpeners() };
}

/** Copies of the seeded recording from `count` earlier days, for a longer Library; the app sees them after a refresh. Returns what removes them. */
export function moreRecordings(count: number): () => void {
  const videos = join(runDir, "gamerecordings", "video");
  const copies = Array.from({ length: count }, (_, i) => join(videos, SESSION.replace("20261015", `202610${String(i + 1).padStart(2, "0")}`)));
  for (const copy of copies) cpSync(join(videos, SESSION), copy, { recursive: true, preserveTimestamps: true });
  return () => copies.forEach((copy) => rmSync(copy, { recursive: true, force: true }));
}

export type StoredRecord = { title: string; status: string; clip?: string; people: string[]; fireshareUrl?: string };

/** Where a recording's highlights file is. */
export const highlightsFile = (recording = RECORDING_ID) => join(dataDir, "highlights", `${recording.replaceAll("/", "__")}.highlights.json`);

/** A recording's highlights file as it is on disk now. */
export function storedRecords(recording = RECORDING_ID): StoredRecord[] {
  return (JSON.parse(readFileSync(highlightsFile(recording), "utf8")) as { records: StoredRecord[] }).records;
}

/** Env of this run's display, once it is there. */
let displayEnv: NodeJS.ProcessEnv = {};

/**
 * Reads what is on the clipboard of this run's display as `type`; `null` if it holds nothing of that type.
 * Only where `ownClipboard`.
 */
export function clipboard(type: "text/uri-list" | "text/plain"): string | null {
  try {
    return execFileSync("wl-paste", ["--no-newline", "--type", type], { env: displayEnv, encoding: "utf8", timeout: 5_000, stdio: "pipe" });
  } catch {
    return null;
  }
}

/** Whether a check may copy something and read it with `clipboard`: not on the dev's own display, and only with wl-clipboard. */
export const ownClipboard = () => !VISIBLE && displayEnv.WAYLAND_DISPLAY !== undefined && has("wl-paste");

const has = (cmd: string) => (process.env.PATH ?? "").split(":").some((d) => existsSync(join(d, cmd)));

/** Env of a display nobody sees, or of the current one with `--visible`. */
async function display(): Promise<NodeJS.ProcessEnv> {
  if (VISIBLE) return process.env;
  const { width, height } = DISPLAY_SIZE;
  const runtime = process.env.XDG_RUNTIME_DIR;
  if (runtime && has("kwin_wayland")) {
    const socket = `wl-ui-check-${process.pid}`;
    // Its own D-Bus, so it does not meet the KWin of a running desktop.
    start("display", "dbus-run-session", ["kwin_wayland", "--virtual", "--no-lockscreen", "--width", `${width}`, "--height", `${height}`, "--socket", socket]);
    await until("the headless KWin", () => existsSync(join(runtime, socket)));
    return { ...process.env, DISPLAY: undefined, WAYLAND_DISPLAY: socket, GDK_BACKEND: "wayland" };
  }
  if (has("Xvfb")) {
    // It picks a free display and prints its number once it is ready.
    start("display", "Xvfb", ["-displayfd", "1", "-screen", "0", `${width}x${height}x24`]);
    const number = await until("Xvfb", () => /^\d+$/m.exec(readFileSync(join(runDir, "display.log"), "utf8"))?.[0]);
    return { ...process.env, WAYLAND_DISPLAY: undefined, DISPLAY: `:${number}`, GDK_BACKEND: "x11" };
  }
  throw new Error("no headless display: install kwin or Xvfb, or pass --visible");
}

/** The key of an element reference in WebDriver JSON (fixed by the spec). */
const ELEMENT_KEY = "element-6066-11e4-a52e-4f735466cecf";

/**
 * Page script for `--visible`: draws a pointer where the page's mouse events happen (WebDriver
 * does not move the system's pointer) and names each key it gets. A popover, so it is above
 * dialogs too; it takes no events itself. `arguments[0]`: the glide in ms.
 */
const DRAW_INPUT = `
  const glide = arguments[0];
  const layer = document.createElement("div");
  layer.popover = "manual";
  layer.setAttribute("aria-hidden", "true");
  layer.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh;margin:0;padding:0;border:0;background:none;overflow:hidden;pointer-events:none";
  layer.innerHTML = '<svg width="28" height="28" viewBox="0 0 24 24" style="position:absolute;left:0;top:0;transform:translate(50vw,50vh);transition:transform ' + glide * 0.8 + 'ms ease-in-out;filter:drop-shadow(0 1px 3px #000)"><path d="M3 2l7 18 2.5-7.5L20 10z" fill="#ffd400" stroke="#000" stroke-width="1.5"/></svg>'
    + '<div style="position:absolute;left:50%;bottom:48px;transform:translateX(-50%);padding:8px 18px;border-radius:8px;background:#000c;color:#ffd400;font:600 22px system-ui;opacity:0"></div>';
  document.body.append(layer);
  const [pointer, caption] = layer.children;
  const onTop = () => { layer.hidePopover(); layer.showPopover(); };
  layer.showPopover();
  addEventListener("mousemove", (e) => { pointer.style.transform = "translate(" + (e.clientX - 3) + "px," + (e.clientY - 2) + "px)"; }, true);
  addEventListener("mousedown", (e) => {
    onTop();
    const ring = document.createElement("div");
    ring.style.cssText = "position:absolute;width:40px;height:40px;border:3px solid #ffd400;border-radius:50%;left:" + (e.clientX - 23) + "px;top:" + (e.clientY - 23) + "px";
    layer.append(ring);
    ring.animate([{ transform: "scale(.2)", opacity: 1 }, { transform: "scale(1.3)", opacity: 0 }], 600).finished.then(() => ring.remove());
  }, true);
  addEventListener("keydown", (e) => {
    onTop();
    const mods = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift"].filter(Boolean);
    caption.textContent = [...mods, e.key === " " ? "Space" : e.key.length === 1 ? e.key.toUpperCase() : e.key].join(" + ");
    caption.animate([{ opacity: 1 }, { opacity: 1, offset: 0.7 }, { opacity: 0 }], 1400);
  }, true);
`;

/** The few WebDriver calls a check needs (https://www.w3.org/TR/webdriver2/). */
export class Page {
  readonly #session: string;
  #shots = 0;

  constructor(session: string) {
    this.#session = session;
  }

  static async open(): Promise<Page> {
    const capabilities = { alwaysMatch: { "tauri:options": { application: bin("steamreplay") } } };
    const { sessionId } = await webDriver<{ sessionId: string }>("POST", "/session", { capabilities });
    const page = new Page(`/session/${sessionId}`);
    if (VISIBLE) await page.js(DRAW_INPUT, PACE_MS);
    return page;
  }

  close = () => webDriver("DELETE", this.#session);

  /** Runs `body` in the page; `args` are its `arguments`. */
  js = <T>(body: string, ...args: unknown[]) => webDriver<T>("POST", `${this.#session}/execute/sync`, { script: body, args });

  /** Real key events for the focused element; `KEYS` has those without a character. */
  async key(value: string) {
    await this.perform({ type: "key", id: "keys", actions: [{ type: "keyDown", value }, { type: "keyUp", value }] });
  }

  /** Moves the pointer to the middle of the element and clicks: real mouse events, hover included. */
  click = (xpath: string) => this.#press(xpath, 1);

  doubleClick = (xpath: string) => this.#press(xpath, 2);

  async #press(xpath: string, times: number) {
    await this.#pointAt(xpath, (origin) => ({
      type: "pointer",
      id: "mouse",
      actions: [
        { type: "pointerMove", x: 0, y: 0, origin },
        // The drawn pointer glides there before the button goes down.
        { type: "pause", duration: VISIBLE ? PACE_MS : 0 },
        ...Array.from({ length: times }, () => [{ type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }]).flat(),
      ],
    }));
  }

  /**
   * Performs what `source` makes for the element at `xpath`. The app may redraw it between finding it and
   * pointing at it: then the driver refuses the first move, before any button went down, and it is found again.
   */
  async #pointAt(xpath: string, source: (origin: object) => object) {
    for (let tries = 1; ; tries++) {
      const element = { [ELEMENT_KEY]: await until(xpath, () => this.#find(xpath)) };
      try {
        await this.js(`arguments[0].scrollIntoView({ block: "nearest" })`, element);
        return await this.perform(source(element));
      } catch (e) {
        if (tries === 3 || !String(e).includes("stale element reference")) throw e;
      }
    }
  }

  /** Drags the middle of the element by `dx`, `dy` pixels. */
  async drag(xpath: string, dx: number, dy: number) {
    await this.#pointAt(xpath, (origin) => ({
      type: "pointer",
      id: "mouse",
      actions: [
        { type: "pointerMove", x: 0, y: 0, origin },
        { type: "pointerDown", button: 0 },
        { type: "pointerMove", x: Math.round(dx / 2), y: Math.round(dy / 2), origin: "pointer", duration: 100 },
        { type: "pointerMove", x: dx - Math.round(dx / 2), y: dy - Math.round(dy / 2), origin: "pointer", duration: 100 },
        { type: "pointerUp", button: 0 },
      ],
    }));
  }

  /** Gives the window another size, as its edges do for a person. The app stops it at its smallest one: `stopsAt`. */
  async resize(width: number, height: number, stopsAt = { width, height }) {
    await webDriver("POST", `${this.#session}/window/rect`, { width, height });
    await until(`a window of ${stopsAt.width}×${stopsAt.height}`, () =>
      this.js<boolean>(`return innerWidth === arguments[0] && innerHeight === arguments[1]`, stopsAt.width, stopsAt.height),
    );
    // The page hears of it with its next frame.
    await this.js(`return new Promise((done) => requestAnimationFrame(() => done(true)))`);
  }

  /** Loads the page again, as a restart of the app does for all that is kept in `localStorage`. */
  async reload() {
    await webDriver("POST", `${this.#session}/refresh`, {});
    if (VISIBLE) await this.js(DRAW_INPUT, PACE_MS);
  }

  /** Runs one WebDriver input source, for what `key` and `click` don't cover: drags, key combinations. */
  async perform(source: object) {
    await webDriver("POST", `${this.#session}/actions`, { actions: [source] });
    if (VISIBLE) await sleep(PACE_MS);
  }

  async #find(xpath: string): Promise<string | null> {
    const found = await webDriver<Record<string, string>[]>("POST", `${this.#session}/elements`, { using: "xpath", value: xpath });
    return found.length > 0 ? Object.values(found[0])[0] : null;
  }

  /** Returns the file. */
  async screenshot(name: string): Promise<string> {
    const png = await webDriver<string>("GET", `${this.#session}/screenshot`);
    const file = join(runDir, `${++this.#shots}-${name}.png`);
    writeFileSync(file, Buffer.from(png, "base64"));
    return file;
  }
}

async function webDriver<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`http://127.0.0.1:${DRIVER_PORT}${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const { value } = (await res.json()) as { value: T & { error?: string; message?: string } };
  if (!res.ok) throw new Error(`${method} ${path}: ${value.error}: ${value.message}`);
  return value;
}

export function check(what: string, ok: boolean) {
  if (!ok) throw new Error(`check failed: ${what}`);
  console.log(`ok  ${what}`);
}

async function startApp(fireshare: FireshareMock | undefined, seed: Seed): Promise<Page> {
  for (const name of ["steamreplay", "steamreplay-cli"]) {
    if (!existsSync(bin(name))) throw new Error(`${bin(name)} is missing: run \`cargo build --workspace\` in src-tauri`);
  }
  for (const port of [VITE_PORT, DRIVER_PORT, NATIVE_PORT]) {
    if (await listening(port)) throw new Error(`port ${port} is in use; is another \`pnpm dev\` or UI check running?`);
  }
  console.log(`run folder: ${runDir}`);
  const seeded = seed(fireshare);
  cpSync(dataDir, seededData, { recursive: true });
  const env = (displayEnv = await display());
  start("vite", join(root, "node_modules/.bin/vite"), []);
  const cargoBin = join(homedir(), ".cargo/bin/tauri-driver");
  start("driver", existsSync(cargoBin) ? cargoBin : "tauri-driver", ["--port", `${DRIVER_PORT}`, "--native-port", `${NATIVE_PORT}`], { ...env, ...profile, ...seeded });
  await until("vite", () => listening(VITE_PORT));
  await until("tauri-driver", () => listening(DRIVER_PORT));
  return Page.open();
}

/** The app's data folder as it was before the first start. */
const seededData = join(runDir, "seeded-data");

/** Whether this run's app, or a process of its webview, still runs. */
const appRuns = () =>
  readdirSync("/proc").some((pid) => {
    if (!/^\d+$/.test(pid)) return false;
    try {
      const exe = readlinkSync(`/proc/${pid}/exe`);
      return (exe === bin("steamreplay") || /\/WebKit(Web|Network)Process$/.test(exe)) && readFileSync(`/proc/${pid}/environ`, "utf8").includes(profile.XDG_DATA_HOME);
    } catch {
      return false; // Gone, or another user's.
    }
  });

/** Whether a process still runs with its files in `dir`, such as a trial app that was left open. */
const inUse = (dir: string) =>
  readdirSync("/proc").some((pid) => {
    try {
      return /^\d+$/.test(pid) && readFileSync(`/proc/${pid}/environ`, "utf8").includes(`${dir}/`);
    } catch {
      return false; // Gone, or another user's.
    }
  });

/** Deletes the folders of runs that ended days ago. They pile up to many GB otherwise. */
function deleteOldRuns() {
  for (const name of readdirSync(tmpdir()).filter((n) => n.startsWith(RUN_PREFIX))) {
    const dir = join(tmpdir(), name);
    try {
      if (Date.now() - statSync(dir).mtimeMs > KEEP_RUNS_MS && !inUse(dir)) rmSync(dir, { recursive: true, force: true });
    } catch {
      // Another run deletes it too, or it is another user's.
    }
  }
}

/** Leaves only the screenshots and logs of a run that passed: its recordings, clips and profile are 80 MB and more. */
async function slimDown() {
  await until("the app to quit", () => !appRuns(), 5_000);
  for (const entry of readdirSync(runDir, { withFileTypes: true }))
    if (entry.isDirectory()) rmSync(join(runDir, entry.name), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

/**
 * Closes the app and starts it on the library and profile as they were seeded: no exports, no decided
 * highlights, default preferences. Only the waveform's cache stays, not that of the laughter analysis:
 * whether that got done would depend on how long the parts before ran. Connected to `fireshare` if given.
 */
async function startOver(page: Page, fireshare: FireshareMock | undefined): Promise<Page> {
  await page.close();
  await until("the app to quit", () => !appRuns());
  for (const dir of [dataDir, join(runDir, "exports"), join(profile.XDG_CACHE_HOME, "de.steamreplay.app/steamreplay/laughter")]) rmSync(dir, { recursive: true, force: true });
  cpSync(seededData, dataDir, { recursive: true });
  const file = join(dataDir, "settings.json");
  const settings = JSON.parse(readFileSync(file, "utf8")) as object;
  writeFileSync(file, JSON.stringify({ ...settings, fireshareUrl: fireshare?.url, fireshareToken: fireshare?.token }));
  return Page.open();
}

/** Ends the run after a signal. The app still writes while it quits, so its folder can only go once it is gone. */
async function stopped(discard: boolean) {
  stopAll();
  if (discard) {
    try {
      await until("the app to quit", () => !appRuns(), 5_000);
      rmSync(runDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (e) {
      console.error(`${runDir} is still there: ${e instanceof Error ? e.message : e}`);
    }
  }
  process.exit(130);
}

/**
 * Seeds and starts the app, runs `steps` on it and stops everything. A failure is a screenshot and
 * exit code 1. With `fireshare` the app starts connected to that mock, else it is not connected.
 * `seed` replaces the default library of one recording. For a check with several parts, `again` starts
 * the app over for the next one (see `startOver`). `discard` deletes the run folder when a signal ends the run.
 */
export async function withApp(
  steps: (page: Page, again: (fireshare?: FireshareMock) => Promise<Page>) => Promise<void>,
  { fireshare, seed = seedOneRecording, discard = false }: { fireshare?: FireshareMock; seed?: Seed; discard?: boolean } = {},
) {
  const started = Date.now();
  // The helpers have their own process groups, so Ctrl+C or a closed terminal does not reach them by itself.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.once(signal, () => void stopped(discard));
  let page: Page | undefined;
  let passed = false;
  deleteOldRuns();
  try {
    const first = await startApp(fireshare, seed);
    page = first;
    await steps(first, async (mock) => (page = await startOver(page ?? first, mock)));
    console.log(`passed in ${((Date.now() - started) / 1000).toFixed(1)} s`);
    if (VISIBLE) await sleep(3 * PACE_MS);
    passed = !process.exitCode;
  } catch (e) {
    await page?.screenshot("failed").catch(() => {});
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  } finally {
    await page?.close().catch(() => {});
    fireshare?.close();
    stopAll();
    if (passed) await slimDown().catch((e: unknown) => console.error(`${runDir} keeps its files: ${e instanceof Error ? e.message : e}`));
  }
}
