// Nightcap Recordings for the UI checks and the trial library: six streams with a tone per Track, made
// by the Rust tests' own fixture (`src-tauri/testkit`), whose `nightcap::Spec` says what each field does.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bin, profile } from "./ui-driver.ts";

/** What a Track plays; a tone in Hz, an ffmpeg audio source, or a file. Silent once that ends. */
type Sound = { tone: number } | "silence" | { lavfi: string } | { file: string };
type Tracks<T> = { game: T; mic: T; voice: T; other: T };

export type NightcapSpec = {
  appid: number;
  game: string;
  /** ISO 8601 in UTC; the folder is named after it. */
  start: string;
  /** `null`: no `nightcap.json`. */
  format: number | null;
  /** Over 1: a Recording that was trimmed already. */
  firstChunk: number;
  /** Of 3 s each. */
  chunks: number;
  sounds: Partial<Tracks<Sound>>;
  /** Milliseconds from the Recording's start; with a name it is an achievement's. */
  markers: { timeMs: number; achievement?: string }[];
  codec: "h264" | "hevc" | "av1";
  width: number;
  height: number;
  fps: number;
};

export type NightcapRecording = {
  /** `<root>/video/bg_<appid>_<time>`. */
  dir: string;
  append: (chunks: number) => void;
  /** Deletes the oldest chunks; with the last one, the whole Recording. */
  trim: (chunks: number) => void;
  /** Makes `session.mpd` that many seconds old; `"recording"`: as if being written for the next hour. */
  age: (seconds: number | "recording") => void;
};

function fixture(args: string[], input?: string): string {
  const program = bin("nightcap-fixture");
  if (!existsSync(program)) throw new Error(`${program} is missing: run \`cargo build --workspace\` in src-tauri`);
  return execFileSync(program, args, { encoding: "utf8", input }).trim();
}

/** Makes one under `root`, a folder shaped like Nightcap's root. A big enough picture to look at, unless `spec` has its own. */
export function makeNightcap(root: string, spec: Partial<NightcapSpec> = {}): NightcapRecording {
  const dir = fixture(["make", root], JSON.stringify({ width: 1280, height: 720, ...spec }));
  return {
    dir,
    append: (chunks) => void fixture(["append", dir, `${chunks}`]),
    trim: (chunks) => void fixture(["trim", dir, `${chunks}`]),
    age: (seconds) => void fixture(["age", dir, `${seconds}`]),
  };
}

/** Writes Nightcap's pointer file into this run's profile, so that the app and the CLI find the recordings in `root`. */
export function pointAt(root: string) {
  const dir = join(profile.XDG_CONFIG_HOME, "nightcap");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "root"), `${root}\n`);
}

/** How loud each Track's own tone is in a media file, such as an exported clip (dBFS): about -18 if it is there, under -60 if not. */
export const trackLevels = (file: string) => JSON.parse(fixture(["levels", file])) as Tracks<number>;
