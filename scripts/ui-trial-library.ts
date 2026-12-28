// A believable made-up library for a trial run of the app (`ui-trial.ts`): several games and accounts,
// long and odd names, damaged and emptied recordings, clips, markers, ten suggestions and a running gag, and
// two recordings from Nightcap. It is a whole fake Steam folder under a fake HOME, and a Nightcap folder of
// its own, so the machine's own recordings are never read.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeNightcap, pointAt } from "./ui-nightcap.ts";
import { type Seed, bin, dataDir, finished, profile, runDir, withFakeOpeners } from "./ui-driver.ts";

/** Nightcap's root, beside Steam's folder. */
export const nightcapRoot = join(runDir, "nightcap");
const home = join(runDir, "home");
const steam = join(home, ".local/share/Steam");
const footage = join(runDir, "footage.mp4");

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
        ...["-f", "lavfi", "-i", `testsrc2=size=1280x720:rate=30:duration=${MAIN_S}`],
        // Quiet, with a loud part of 4 s every minute.
        ...["-f", "lavfi", "-i", `sine=frequency=440:sample_rate=48000:duration=${MAIN_S}`],
        ...["-af", "volume='if(lt(mod(t+40,60),4),1,0.05)':eval=frame"],
      ];
  const nvenc = execFileSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8" }).includes("hevc_nvenc");
  const encode = (codec: string[]) =>
    // Square pixels: a clip with another pixel shape showed a black picture in WebKitGTK.
    ffmpeg(...input, "-vf", "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:-1:-1,setsar=1,fps=30", ...codec, ..."-pix_fmt yuv420p -tag:v hvc1 -c:a aac -ac 2 -ar 48000".split(" "), footage);
  const software = "-c:v libx265 -preset ultrafast -x265-params log-level=error:keyint=90:min-keyint=90:scenecut=0 -b:v 2M".split(" ");
  if (!nvenc) return encode(software);
  try {
    encode("-c:v hevc_nvenc -preset p2 -g 90 -bf 0 -forced-idr 1 -no-scenecut 1 -b:v 2M".split(" "));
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
  finished(dir);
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

/** Nightcap's side: a shortcut Steam knows no name for, with markers, and a game that Steam recorded too. */
function makeNightcaps() {
  const markers = [{ timeMs: 30_000 }, { timeMs: 75_000, achievement: "Hit Me One More Time" }];
  makeNightcap(nightcapRoot, { appid: 3_111_222_333, game: "Dungeon Demo (Itch)", start: "2026-12-23T19:15:00.250Z", chunks: 60, markers });
  makeNightcap(nightcapRoot, { appid: Number(KART), game: GAMES[KART], start: "2026-12-23T21:40:10.700Z", firstChunk: 11, chunks: 30 });
  pointAt(nightcapRoot);
}

/** Through the CLI, the real write path. */
function suggest(env: NodeJS.ProcessEnv) {
  const cli = (args: string[], input?: unknown) =>
    execFileSync(bin("steamreplay-cli"), ["highlights", ...args, "--recording", MAIN_RECORDING], { encoding: "utf8", env, input: input === undefined ? undefined : JSON.stringify(input) });
  cli(["suggest", "--model", "ui-trial"], SUGGESTIONS);
  const { records } = JSON.parse(cli(["list"])) as { records: { id: string; title: string }[] };
  const members = records.filter((r) => /goblin's hat|Hat, again/.test(r.title)).map((r) => r.id);
  cli(["suggest", "--model", "ui-trial", "--done"], { suggestions: [], gags: [{ title: "The goblin's hat", reason: "The hat comes back twice.", members }] });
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
  rmSync(footage);

  writeTimeline(main, [
    [80, "usermarker", ""],
    [81, "usermarker", ""],
    [170, "achievement", "Speak Friend and Enter the Wrong Password Eleven Times"],
    [258, "usermarker", "Boss"],
    [600, "usermarker", ""],
    [700, "error", "#GameRecording_RecordingFailed"],
  ]);
  writeTimeline(kart, [[20, "usermarker", ""], [250, "usermarker", "Finish"]]);

  // Steam drops old chunks from the front; here three are lost in the middle as well.
  for (const n of [...Array.from({ length: 20 }, (_, i) => i + 1), 60, 61, 62]) {
    for (const stream of [0, 1]) rmSync(join(sessionDir(kart), `chunk-stream${stream}-${`${n}`.padStart(5, "0")}.m4s`));
  }
  writeFileSync(join(sessionDir(siege), "session.mpd"), "<MPD><Period");
  finished(sessionDir(siege));
  mkdirSync(sessionDir({ account: ANA, app: KART, start: "20261215_220000" })); // Steam emptied this one.

  makeNightcaps();

  mkdirSync(dataDir, { recursive: true });
  const settings = { exportDirOverride: join(runDir, "exports"), ...(fireshare && { fireshareUrl: fireshare.url, fireshareToken: fireshare.token }) };
  writeFileSync(join(dataDir, "settings.json"), JSON.stringify(settings));
  const env = { HOME: home, PATH: withFakeOpeners() };
  suggest({ ...process.env, ...profile, ...env });
  return env;
};
