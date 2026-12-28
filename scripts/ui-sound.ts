// What a UI check hears: a sound server of its own (PipeWire) with a sink that leads nowhere, recorded
// and measured. Nothing gets to the speakers, whether or not the check runs without sound devices.

import { execFileSync, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { runDir, until } from "./ui-driver.ts";
import { trackLevels } from "./ui-nightcap.ts";

const has = (cmd: string) => {
  try {
    execFileSync("which", [cmd], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};

/** Whether this machine can: without PipeWire, a check leaves out what it would listen to, and says so. */
export const canListen = ["pipewire", "pipewire-pulse", "wireplumber", "pactl", "dbus-run-session"].every(has);

let env: NodeJS.ProcessEnv | null = null;

/**
 * What runs the server, and ends it with all its processes once its input closes. The system closes that when
 * the check's process is gone, however it went. It holds no other file of ours, such as the locks of `capped.sh`.
 */
const SERVER = `
  for fd in /proc/self/fd/*; do fd=\${fd##*/}; [ "$fd" -le 2 ] || eval "exec $fd>&-" 2>/dev/null; done
  trap 'trap "" TERM; kill 0; wait' EXIT
  trap exit TERM INT HUP
  pipewire & sleep .5; wireplumber -p policy & sleep .5; pipewire-pulse &
  read -r _`;

/** Starts the server; returns the env that makes a program play there. It ends with this process. */
export async function startSound(): Promise<NodeJS.ProcessEnv> {
  const dir = join(runDir, "sound");
  mkdirSync(join(dir, "pulse"), { recursive: true });
  const ours = { PIPEWIRE_RUNTIME_DIR: dir, PULSE_RUNTIME_PATH: join(dir, "pulse"), PULSE_SERVER: `unix:${join(dir, "pulse/native")}`, XDG_STATE_HOME: join(dir, "state") };
  env = { ...process.env, ...ours };
  const server = spawn("dbus-run-session", ["bash", "-c", SERVER], { env, detached: true, stdio: ["pipe", "ignore", "ignore"] });
  // Neither the server nor the pipe keeps this process from ending.
  server.unref();
  (server.stdin as unknown as { unref: () => void }).unref();
  await until("the sound server", () => {
    try {
      pactl("info");
      return true;
    } catch {
      return false;
    }
  });
  pactl("load-module", "module-null-sink", "sink_name=nowhere", "rate=48000");
  pactl("set-default-sink", "nowhere");
  return ours;
}

const pactl = (...args: string[]) => execFileSync("pactl", args, { env: env!, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

let recorded = 0;

const PIECES = 5;

/**
 * How loud each Track's tone is in what plays for the next `seconds` (dBFS): the middle one of five pieces,
 * as a short hiccup of a busy machine makes a whole recording measure quieter than it is.
 */
export function heardLevels(seconds = 1.5): ReturnType<typeof trackLevels> {
  // In a folder, which goes when the check passes.
  const file = join(runDir, "sound", `heard-${++recorded}.wav`);
  const record = ["-hide_banner", "-nostdin", "-v", "error", "-f", "pulse", "-i", "nowhere.monitor"];
  execFileSync("ffmpeg", [...record, "-t", `${seconds}`, file], { env: env! });
  const pieces = Array.from({ length: PIECES }, (_, i) => {
    const piece = file.replace(".wav", `-${i}.wav`);
    execFileSync("ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-ss", `${(i * seconds) / PIECES}`, "-i", file, "-t", `${seconds / PIECES}`, piece]);
    return trackLevels(piece);
  });
  const middle = (track: "game" | "mic" | "voice" | "other") => pieces.map((p) => p[track]).sort((a, b) => a - b)[Math.floor(PIECES / 2)];
  return { game: middle("game"), mic: middle("mic"), voice: middle("voice"), other: middle("other") };
}
