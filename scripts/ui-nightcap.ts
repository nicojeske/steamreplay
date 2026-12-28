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

/** 9 s that the model takes for laughter, from `at` seconds on; `laugh()` in `src-tauri/core/tests/listen.rs` says what it is made of. */
export function laugh(at: number) {
  const bout = "mod(t,1.4)";
  const ha = `mod(${bout}*5.5,1)`;
  const voiced = `lt(${ha},0.5)*sin(PI*${ha}/0.5)`;
  const breath = `gte(${ha},0.5)*sin(PI*(${ha}-0.5)/0.5)`;
  const phase = `(550*${bout}-75*${bout}*${bout}+6*sin(2*PI*5.5*${bout})/6.283)`;
  const buzz = `${voiced}*(pow(1-mod(${phase},1),3)-0.25)`;
  const noise = `0.12*${breath}*(random(0)-0.5)+0.03*${voiced}*(random(1)-0.5)`;
  const vowel = [[800, 150, 22], [1250, 180, 18], [2800, 300, 14], [3700, 400, 8]].map(([f, w, g]) => `equalizer=f=${f}:t=h:w=${w}:g=${g}`).join();
  return { lavfi: `aevalsrc='(1-0.4*${bout}/1.4)*(${buzz}+${noise})':s=48000:d=9,${vowel},lowpass=f=7000,highpass=f=150,volume=0.35,alimiter=limit=0.7,adelay=${at * 1000}:all=1` };
}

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

/**
 * How loud each Track's own tone is in an audio stream of a media file, such as an exported clip (dBFS): about -18 if it is there, under -60 if not.
 * Of a joined clip, look only at the first `seconds`: the tones jump at a join, which would count as quieter.
 */
export const trackLevels = (file: string, stream = 0, seconds?: number) =>
  JSON.parse(fixture(["levels", file, `${stream}`, ...(seconds ? [`${seconds}`] : [])])) as Tracks<number>;

/** The names of a media file's audio streams, with a `*` behind those marked default. */
export function audioStreams(file: string): string[] {
  const args = "-v error -select_streams a -show_entries stream_tags=handler_name:stream_disposition=default -of json";
  type Stream = { disposition: { default: number }; tags: { handler_name: string } };
  const { streams } = JSON.parse(execFileSync("ffprobe", [...args.split(" "), file], { encoding: "utf8" })) as { streams: Stream[] };
  return streams.map((s) => s.tags.handler_name + (s.disposition.default ? "*" : ""));
}
