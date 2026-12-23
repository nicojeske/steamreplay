// A believable made-up library for a trial run of the app (`ui-trial.ts`): several games and accounts,
// long and odd names, damaged and emptied recordings, clips, markers, ten suggestions and a running gag.
// It is a whole fake Steam folder under a fake HOME, so the machine's own Steam library is never read.

import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GAGS, HOUR_S, HOUR_SUGGESTIONS, fakeMoments, prng } from "../src/components/editor/proto/fakeData.ts";
import type { FireshareMock } from "./fireshare-mock.ts";
import { seedClips } from "./ui-trial-clips.ts";
import { type Seed, bin, dataDir, profile, runDir } from "./ui-driver.ts";

const home = join(runDir, "home");
const steam = join(home, ".local/share/Steam");
const footage = join(runDir, "footage.mp4");
/** The links the app tried to open. */
export const openedLinks = join(runDir, "opened.log");

const [ANA, BEN] = ["111111111", "222222222"];
const GOBLIN = "900001";
const LONG_NAME = "900002";
const KART = "900003";
const SIEGE = "900004";
const FISHING = "900005";
/** A non-Steam game: Steam keeps no name for it. */
const NAMELESS = "17456775015620935680";
const GAMES = {
  [GOBLIN]: "Goblin Tunnels",
  [LONG_NAME]: "The Extraordinarily Long Adventures of Captain Barnaby and the Clockwork Lighthouse: Definitive Anniversary Edition",
  [KART]: "Kart Chaos 3",
  [SIEGE]: "Siege & Söhne: Überlebt! 生存",
  [FISHING]: "Quiet Fishing",
};

/** The recording with the markers, suggestions and the gag; as `data-id` it has the account in front. */
export const MAIN_RECORDING = `${ANA}/bg/bg_${GOBLIN}_20261222_201530`;
const MAIN_S = 732;
// PROTOTYPE (#140): an evening of an hour with 28 suggestions, two gags and speech-like sound.
export const HOUR_RECORDING = `${ANA}/bg/bg_${GOBLIN}_20261222_213000`;

type Session = { account: string; app: string; start: string; from: number; seconds: number; silent?: boolean };
const SESSIONS: Session[] = [
  { account: ANA, app: GOBLIN, start: "20261222_201530", from: 0, seconds: MAIN_S },
  { account: ANA, app: GOBLIN, start: "20261221_210012", from: 180, seconds: 300 },
  { account: ANA, app: LONG_NAME, start: "20261218_235015", from: 60, seconds: 60 },
  { account: ANA, app: NAMELESS, start: "20261217_180000", from: 240, seconds: 90 },
  { account: ANA, app: KART, start: "20261216_200000", from: 300, seconds: 300 },
  { account: ANA, app: SIEGE, start: "20261214_120000", from: 0, seconds: 60 },
  { account: ANA, app: FISHING, start: "20250803_090000", from: 600, seconds: 60, silent: true },
  // The same game and evening on a second account.
  { account: BEN, app: GOBLIN, start: "20261222_201528", from: 0, seconds: 120 },
];

const recordings = (account: string) => join(steam, "userdata", account, "gamerecordings");
const sessionDir = (s: Pick<Session, "account" | "app" | "start">) => join(recordings(s.account), "video", `bg_${s.app}_${s.start}`);
const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-hide_banner", "-nostdin", "-v", "error", "-y", ...args]);

/** Steam records HEVC with a keyframe every 3 s. Footage of your own: `TRIAL_FOOTAGE=<video file>`. */
function makeFootage() {
  const own = process.env.TRIAL_FOOTAGE;
  const input = own
    ? ["-stream_loop", "-1", "-t", `${MAIN_S}`, "-i", own]
    : [
        ...["-f", "lavfi", "-i", `gradients=size=1280x720:rate=30:duration=${MAIN_S}:speed=0.008:nb_colors=4:c0=0x0b1420:c1=0x6a4a8c:c2=0xc98544:c3=0x14323a`],
        // Quiet, with a loud part of 4 s every minute.
        ...["-f", "lavfi", "-i", `sine=frequency=440:sample_rate=48000:duration=${MAIN_S}`],
        ...["-af", "volume='if(lt(mod(t+40,60),4),1,0.05)':eval=frame"],
      ];
  const nvenc = execFileSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8" }).includes("hevc_nvenc");
  const encode = (codec: string[]) =>
    // Square pixels: a clip with another pixel shape showed a black picture in WebKitGTK.
    ffmpeg(...input, "-vf", "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:-1:-1,setsar=1,fps=30", ...codec, ..."-pix_fmt yuv420p -tag:v hvc1 -c:a aac -ac 2 -ar 48000".split(" "), footage);
  const software = "-c:v libx265 -preset ultrafast -x265-params log-level=error:keyint=90:min-keyint=90:scenecut=0 -b:v 400k".split(" ");
  if (!nvenc) return encode(software);
  try {
    encode("-c:v hevc_nvenc -preset p2 -g 90 -bf 0 -forced-idr 1 -no-scenecut 1 -b:v 400k".split(" "));
  } catch {
    encode(software); // ffmpeg knows the encoder, but this machine has no such GPU.
  }
}

function writeSession(dir: string, { from, seconds, silent }: Pick<Session, "from" | "seconds" | "silent">) {
  mkdirSync(dir, { recursive: true });
  ffmpeg(
    ...["-ss", `${from}`, "-t", `${seconds}`, "-i", footage],
    ...(silent ? ["-f", "lavfi", "-t", `${seconds}`, "-i", "anullsrc=r=48000:cl=stereo", ..."-map 0:v -map 1:a -c:v copy -c:a aac".split(" ")] : ["-c", "copy"]),
    ..."-f dash -seg_duration 3 -use_template 1 -use_timeline 0".split(" "),
    ...["-init_seg_name", "init-stream$RepresentationID$.m4s"],
    ...["-media_seg_name", "chunk-stream$RepresentationID$-$Number%05d$.m4s"],
    join(dir, "session.mpd"),
  );
}

/** A Steam clip: a cut of a session, which records where in that session it sits. */
function writeClip(session: Session, at: number, seconds: number, name: string) {
  const dir = join(recordings(session.account), "clips", name, "video", `bg_${session.app}_${session.start}`);
  writeSession(dir, { from: session.from + at, seconds });
  const mpd = join(dir, "session.mpd");
  const start = `PT0H${Math.floor(at / 60)}M${at % 60}.0S`;
  writeFileSync(mpd, readFileSync(mpd, "utf8").replace(/(<Period id="0" start=)"[^"]*"/, `$1"${start}"`));
}

type Mark = [second: number, type: "usermarker" | "achievement" | "error", title: string];

function writeTimeline({ account, app, start, seconds }: Session, marks: Mark[]) {
  const [, y, mo, d, h, mi, s] = /^(\d{4})(\d\d)(\d\d)_(\d\d)(\d\d)(\d\d)$/.exec(start)!;
  const entries = marks.map(([t, type, title], id) => {
    const entry = { id: `${id}`, time: `${t * 1000}`, type };
    if (type === "achievement") return { ...entry, achievement_name: title };
    if (type === "error") return { ...entry, description: title };
    return { ...entry, title, description: "", icon: "steam_marker", priority: 0, duration: "0", possible_clip: 2 };
  });
  const dir = join(recordings(account), "timelines");
  mkdirSync(dir, { recursive: true });
  const daterecorded = `${Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${s}`) / 1000}`;
  writeFileSync(join(dir, `timeline_${app}${start}.json`), JSON.stringify({ daterecorded, starttime: "0", entries, endtime: `${seconds * 1000}` }));
}

const span = (startS: number, endS: number) => ({ startS, endS });
const SUGGESTIONS = [
  { ...span(24, 41), kind: "story", title: "The breakup on the bridge", reason: "Ana and Ben argue about the robot hand; quiet start, strong last line.", rank: 3, quote: "You broke my heart, and I have a robot hand." },
  { ...span(68, 88), kind: "funny", title: "Everyone loses it over the goblin's hat", reason: "Long shared laugh right after the reveal.", rank: 5 },
  { segments: [span(120, 131), span(160, 180)], kind: "funny", title: "The password that nobody remembers and the door that was open the whole time, part one", reason: "Setup two minutes in, the pay-off is the laugh at 2:50 when Cem simply walks through the door that had never been locked in the first place.", rank: 4, quote: "It was open. It was open the entire time." },
  { ...span(196, 214), kind: "hype", title: "Last-second save", reason: "Shout and applause.", rank: 4 },
  { ...span(246, 270), kind: "funny", title: "Boss dies to a chicken", reason: "Everybody laughs for ten seconds.", rank: 5, quote: "THE CHICKEN GOT HIM" },
  { ...span(300, 304), kind: "fail", title: "Oops", reason: "Falls off.", rank: 1 },
  { segments: [span(330, 340), span(352, 361), span(398, 410)], kind: "funny", title: "Three tries at one jump", reason: "Each failure is funnier.", rank: 3 },
  { ...span(455, 470), kind: "other", title: "Strange noise", reason: "Nobody knows what this was.", rank: 2 },
  { ...span(500, 516), kind: "funny", title: "Hat, again", reason: "Call-back to the hat.", rank: 4 },
  { ...span(640, 676), kind: "hype", title: "Final push", reason: "Loud, fast, everyone talking at once.", rank: 3 },
];

/** Through the CLI, the real write path. */
function suggest(env: NodeJS.ProcessEnv) {
  const cli = (args: string[], input?: unknown) =>
    execFileSync(bin("steamreplay-cli"), ["highlights", ...args, "--recording", MAIN_RECORDING], { encoding: "utf8", env, input: input === undefined ? undefined : JSON.stringify(input) });
  cli(["suggest", "--model", "ui-trial"], SUGGESTIONS);
  const { records } = JSON.parse(cli(["list"])) as { records: { id: string; title: string }[] };
  const members = records.filter((r) => /goblin's hat|Hat, again/.test(r.title)).map((r) => r.id);
  cli(["suggest", "--model", "ui-trial", "--done"], { suggestions: [], gags: [{ title: "The goblin's hat", reason: "The hat comes back twice.", members }] });
}

/** 16-bit mono speech-like noise: phrases with pauses, loud where the moments are. */
function writeHourSound(file: string) {
  const rate = 8000;
  const pcm = Buffer.alloc(44 + HOUR_S * rate * 2);
  pcm.write("RIFF", 0); pcm.writeUInt32LE(pcm.length - 8, 4); pcm.write("WAVEfmt ", 8);
  pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22); pcm.writeUInt32LE(rate, 24);
  pcm.writeUInt32LE(rate * 2, 28); pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34); pcm.write("data", 36); pcm.writeUInt32LE(pcm.length - 44, 40);
  const loud = new Float32Array(HOUR_S * 10);
  for (const m of fakeMoments("loud")) for (let i = Math.floor(m.startS * 10); i < m.endS * 10 && i < loud.length; i++) loud[i] = Math.max(loud[i], 0.25 + m.score / 22);
  const r = prng(3);
  let level = 0.1;
  let target = 0.1;
  let last = 0;
  for (let i = 0; i < HOUR_S * rate; i++) {
    if (i % 1600 === 0) target = Math.max((r() < 0.35 ? 0.015 : 0.05 + r() * 0.16), loud[Math.floor(i / 800)] * (0.6 + r() * 0.4));
    level += (target - level) * 0.002;
    last = last * 0.6 + (r() * 2 - 1) * 0.4;
    pcm.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(last * 1.6 * level * 32767))), 44 + i * 2);
  }
  writeFileSync(file, pcm);
}

function seedHour(env: NodeJS.ProcessEnv, fireshare: FireshareMock | undefined) {
  const cli = (args: string[], input?: unknown) =>
    execFileSync(bin("steamreplay-cli"), ["highlights", ...args, "--recording", HOUR_RECORDING], { encoding: "utf8", env, input: input === undefined ? undefined : JSON.stringify(input) });
  cli(["suggest", "--model", "ui-trial"], HOUR_SUGGESTIONS.map(({ status: _s, gag: _g, ...rest }) => rest));
  const { records } = JSON.parse(cli(["list"])) as { records: { id: string; title: string }[] };
  const members = (g: number) => HOUR_SUGGESTIONS.filter((x) => x.gag === g).map((x) => records.find((r) => r.title === x.title)!.id);
  cli(["suggest", "--model", "ui-trial", "--done"], { suggestions: [], gags: GAGS.map((title, g) => ({ title, reason: "It keeps coming back.", members: members(g) })) });
  // Kept and ignored without the real approval, which would cut a clip each.
  const file = join(dataDir, "highlights", `${HOUR_RECORDING.replaceAll("/", "__")}.highlights.json`);
  const stored = JSON.parse(readFileSync(file, "utf8")) as { records: { title: string; status: string; clip?: string }[] };
  mkdirSync(join(dataDir, "highlights/clips"), { recursive: true });
  for (const rec of stored.records) {
    rec.status = HOUR_SUGGESTIONS.find((x) => x.title === rec.title)!.status;
    if (rec.status !== "kept") continue;
    rec.clip = join(dataDir, "highlights/clips", `${rec.title.replace(/\W+/g, "-")}.mp4`);
    writeFileSync(rec.clip, "not a real clip");
  }
  writeFileSync(file, JSON.stringify(stored, null, 2));
  if (fireshare) seedClips(file, footage, fireshare, ffmpeg);
}

/** Stands in for the programs that open links, so nothing opens on the user's desktop. */
function fakeOpeners(): string {
  const dir = join(runDir, "bin");
  mkdirSync(dir);
  for (const name of ["xdg-open", "gio", "gnome-open", "kde-open", "kde-open5", "kde-open6", "wslview"]) {
    writeFileSync(join(dir, name), `#!/bin/sh\necho "$*" >> '${openedLinks}'\n`);
    chmodSync(join(dir, name), 0o755);
  }
  return `${dir}:${process.env.PATH}`;
}

export const seedTrialLibrary: Seed = (fireshare) => {
  makeFootage();
  mkdirSync(join(steam, "steamapps"), { recursive: true });
  for (const [app, name] of Object.entries(GAMES)) {
    writeFileSync(join(steam, "steamapps", `appmanifest_${app}.acf`), `"AppState"\n{\n\t"appid"\t\t"${app}"\n\t"name"\t\t"${name}"\n}\n`);
  }
  const [main, , , , kart, siege] = SESSIONS;
  for (const s of SESSIONS) writeSession(sessionDir(s), s);
  writeClip(main, 249, 18, `clip_${GOBLIN}_20261222_202744`);
  const hourSound = join(runDir, "hour.wav");
  writeHourSound(hourSound);
  const hourDir = sessionDir({ account: ANA, app: GOBLIN, start: "20261222_213000" });
  mkdirSync(hourDir, { recursive: true });
  ffmpeg(
    ..."-stream_loop -1 -i".split(" "), footage, "-i", hourSound,
    ...`-t ${HOUR_S} -map 0:v -map 1:a -c:v copy -c:a aac -ar 48000 -ac 2 -f dash -seg_duration 3 -use_template 1 -use_timeline 0`.split(" "),
    ...["-init_seg_name", "init-stream$RepresentationID$.m4s", "-media_seg_name", "chunk-stream$RepresentationID$-$Number%05d$.m4s"],
    join(hourDir, "session.mpd"),
  );
  rmSync(hourSound);

  writeTimeline(main, [
    [80, "usermarker", ""],
    [81, "usermarker", ""],
    [170, "achievement", "Speak Friend and Enter the Wrong Password Eleven Times"],
    [258, "usermarker", "Boss"],
    [600, "usermarker", ""],
    [700, "error", "#GameRecording_RecordingFailed"],
  ]);
  writeTimeline({ account: ANA, app: GOBLIN, start: "20261222_213000", from: 0, seconds: HOUR_S }, [
    [212, "usermarker", ""],
    [431, "usermarker", "door"],
    [765, "achievement", "Poultry in Motion"],
    [1108, "usermarker", ""],
    [1112, "achievement", "Speak Friend and Enter the Wrong Password Eleven Times"],
    [1352, "usermarker", "chess club"],
    [1512, "usermarker", ""],
    [2066, "achievement", "Haggler"],
    [2350, "error", "#GameRecording_RecordingFailed"],
    [3118, "usermarker", ""],
    [3120, "achievement", "Goblin King"],
    [3134, "usermarker", "lava!!"],
  ]);
  writeTimeline(kart, [[20, "usermarker", ""], [250, "usermarker", "Finish"]]);

  // Steam drops old chunks from the front; here three are lost in the middle as well.
  for (const n of [...Array.from({ length: 20 }, (_, i) => i + 1), 60, 61, 62]) {
    for (const stream of [0, 1]) rmSync(join(sessionDir(kart), `chunk-stream${stream}-${`${n}`.padStart(5, "0")}.m4s`));
  }
  writeFileSync(join(sessionDir(siege), "session.mpd"), "<MPD><Period");
  mkdirSync(sessionDir({ account: ANA, app: KART, start: "20261215_220000" })); // Steam emptied this one.

  mkdirSync(dataDir, { recursive: true });
  const settings = { exportDirOverride: join(runDir, "exports"), ...(fireshare && { fireshareUrl: fireshare.url, fireshareToken: fireshare.token }) };
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify(settings));
  const env = { HOME: home, PATH: fakeOpeners() };
  suggest({ ...process.env, ...profile, ...env });
  seedHour({ ...process.env, ...profile, ...env }, fireshare);
  rmSync(footage);
  return env;
};
