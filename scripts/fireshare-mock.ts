// A fake Fireshare for UI checks: `await mockFireshare({...})`, then `withApp(steps, { fireshare })`
// starts the app connected to it. See `ui-check-fireshare.ts` for a check that uses it.
//
// It covers every route SteamReplay calls and keeps state: what the app uploads, corrects or marks
// reviewed is there on the next read. Like Fireshare 1.22 it keeps a Correction's revision, names the
// transcription a transcript is from and refuses an outdated save; `saveAs` plays a second person, and
// `clips.get(id)!.transcript = {...}` transcribes a clip again. A check changes what the app gets in three ways:
//
// - the start data: `mockFireshare({ tags, games, persons, clips, uploadedClip })`;
// - the live data: `fireshare.tags.push(...)`, `fireshare.clips.get(id)!.reviewState = "skipped"`;
// - a scripted answer for a route, in place of the normal one, to fail, stall or send odd data:
//     fireshare.answer("POST /api/upload/token/chunked", { status: 500, body: { error: "disk full" } });
//     fireshare.answer("GET /api/clips/*/context", { delayMs: 3000 });          // slow, else normal
//     fireshare.answer("GET /api/upload/token/options", { drop: true }, { times: 1 });
//     fireshare.answer("GET /api/clips/*/review-video", { cutAfter: 50_000 });  // breaks off in the middle
//
// `fireshare.requests` has every request the app made and `fireshare.uploads` every finished upload.
// The answers' shapes follow what src-tauri/src/fireshare/ and core's speakers/lookup.rs read.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TOKEN = "fsk_mock_token";

export type Game = { id: number; name: string };
export type Tag = { id: number; name: string; color: string | null };
export type Person = { id: number; name: string };
export type StepStatus = "pending" | "running" | "done" | "failed";
export type ReviewState = "awaiting_review" | "reviewed" | "skipped";
export type Word = { text: string; start: number; end: number; speaker: string; logprob?: number | null; unsure?: boolean };
export type Speaker = {
  label: string;
  name: string | null;
  person_id: number | null;
  status: "confirmed" | "suggested" | "anonymous";
  score: number | null;
  has_voice: boolean;
};
/** `made_from` `"tracks"`: Fireshare 1.22 made it from the clip's Tracks, and its Speaker `mic` is the clip's Recorder. */
export type Transcript = { language: string; speakers: Speaker[]; words: Word[]; made_from?: "tracks" | null };
type Correction = { id: string; revision: number; created_at: string; saved_by: { username: string }; saved_at: string };
type Save = { words: Word[]; persons: Record<string, number | null> };

export type Clip = {
  title: string | null;
  duration: number | null;
  /** Scribe's step; `null`: the clip has no such step. */
  scribe: StepStatus | null;
  /** What Scribe heard; `null` until it is done. */
  transcript: Transcript | null;
  laughter: { start: number; end: number }[];
  reviewState: ReviewState | null;
  /** The saved Correction and the transcript as corrected. */
  correction: { meta: Correction; transcript: Transcript } | null;
  /** `false`: the token's account may not review the clip (403, and left out of the review states and the queue). */
  editable: boolean;
  /** Who uploaded it: a user name; `null`: Fireshare doesn't know. Default: the token's account. */
  uploader: string | null;
  game: string | null;
  /** Since when it awaits review: the queue has the clips longest waiting first. Default: now. */
  heldAt: Date;
  /** Its video file, `null` for none. Default: `sampleVideo()`, whatever was uploaded. */
  video?: Buffer | null;
  /** On a Transcript from the Tracks: the Person Fireshare takes for the Recorder, by the upload or the account. */
  recorder: number | null;
  /** The Recorder as a Reviewer named them (`null`: nobody), which counts instead until a revert. */
  recorderChoice?: number | null;
  /** The other people who have it open for review now, by user name. The app's own reports are in `reportedAt`. */
  reviewing: string[];
};

/** A finished upload, with the form fields the app sent (`null`: not sent). */
export type Upload = {
  videoId: string;
  title: string | null;
  gameId: number | null;
  tagIds: number[];
  folder: string | null;
  fileName: string;
  bytes: number;
  /** The Person on its Mic, by id; sent for a clip with Tracks. */
  recorderId: string | null;
  /** When its first frame was recorded, ISO 8601 with a UTC offset. */
  recordedAt: string | null;
  kind: string | null;
  reason: string | null;
  quote: string | null;
};

export type Request = {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: IncomingMessage["headers"];
  /** Parsed JSON, or a form's fields (files as `{ file, bytes }`), or `null`. */
  body: unknown;
};

export type Answer = {
  /** Default 200. */
  status?: number;
  /** A string is sent as it is, anything else as JSON. Without `status` and `body` the normal answer is sent. */
  body?: unknown;
  headers?: Record<string, string>;
  /** Waits this long first. */
  delayMs?: number;
  /** Closes the connection without an answer. */
  drop?: boolean;
  /** Of a video: sends this many bytes, then waits for `pause.until`, or closes the connection. */
  pause?: { after: number; until: Promise<unknown> };
  cutAfter?: number;
};

export type MockOptions = {
  username?: string;
  games?: Game[];
  tags?: Tag[];
  persons?: Person[];
  folderRules?: { folder: string; game_id: number }[];
  /** Clips already on the server, by video id (hex). */
  clips?: Record<string, Partial<Clip>>;
  /**
   * What the server knows about a clip once its upload is done. Default: transcribed at once
   * (`sampleTranscript`) and awaiting review. `{ scribe: "running", transcript: null, reviewState: null }`
   * leaves it transcribing; the app asks again every 30 s, and after each upload.
   */
  uploadedClip?: (upload: Upload) => Partial<Clip>;
  /** `false`: a Fireshare from before v1.19, which doesn't let a token read the clips awaiting review. */
  tokenQueue?: boolean;
  /** `false`: a Fireshare from before v1.22, whose transcripts name no transcription and aren't said to be from the Tracks. */
  namesTranscriptions?: boolean;
};

/** Two Speakers: one named, one with a suggested name, and an unsure word. Fits a clip of 5 s or more. */
export function sampleTranscript(): Transcript {
  return {
    language: "de",
    speakers: [
      { label: "speaker_0", name: "Ana", person_id: 1, status: "confirmed", score: null, has_voice: true },
      { label: "speaker_1", name: "Ben", person_id: 2, status: "suggested", score: 0.79, has_voice: true },
    ],
    words: [
      { text: "Das", start: 0.5, end: 0.8, speaker: "speaker_0", logprob: -0.1 },
      { text: "war", start: 0.8, end: 1.1, speaker: "speaker_0", logprob: -0.1 },
      { text: "knap", start: 1.1, end: 1.6, speaker: "speaker_0", logprob: -2.1, unsure: true },
      { text: "Ja", start: 2.5, end: 2.8, speaker: "speaker_1", logprob: -0.2 },
      { text: "Mann", start: 2.8, end: 3.2, speaker: "speaker_1", logprob: -0.3 },
    ],
  };
}

const samples = new Map<boolean, Buffer>();

/** An MP4 of 6 s, as long as the transcript above needs: a test picture and, unless `sound` is false, a soft tone that swells. Made with ffmpeg once. */
export function sampleVideo({ sound = true } = {}): Buffer {
  const made = samples.get(sound);
  if (made) return made;
  const dir = mkdtempSync(join(tmpdir(), "steamreplay-mock-"));
  try {
    const file = join(dir, "video.mp4");
    execFileSync("ffmpeg", [
      ..."-hide_banner -nostdin -v error".split(" "),
      ...["-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=6"],
      ...(sound ? ["-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000:duration=6", "-af", "volume='0.1+0.1*sin(t*2)':eval=frame"] : []),
      ..."-c:v libx264 -preset ultrafast -pix_fmt yuv420p -c:a aac -movflags +faststart".split(" "),
      file,
    ]);
    const video = readFileSync(file);
    samples.set(sound, video);
    return video;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const newClip = (given: Partial<Clip>, uploader: string): Clip => ({
  title: null,
  duration: null,
  scribe: "done",
  transcript: sampleTranscript(),
  laughter: [],
  reviewState: "awaiting_review",
  correction: null,
  editable: true,
  uploader,
  game: null,
  heldAt: new Date(),
  recorder: null,
  reviewing: [],
  ...given,
});

/** A `Buffer` as `body` is sent as it is. */
type Reply = { status: number; body?: unknown; headers?: Record<string, string> };
const ok = (body: unknown): Reply => ({ status: 200, body });
const MIC = "mic";
const refuse = (status: number, error: string, code?: string): Reply => ({ status, body: { error, ...(code ? { code } : {}) } });

/** Every route the mock serves under `/api/`; the app gets a 404 for any other. `*` is one path segment. */
const ROUTES = [
  "POST /api/connect/start",
  "POST /api/connect/token",
  "GET /api/upload/token",
  "DELETE /api/upload/token",
  "GET /api/upload/token/options",
  "GET /api/upload/token/exists",
  "POST /api/upload/token/chunked",
  "POST /api/clips/review-states",
  "GET /api/clips/awaiting-review",
  "POST /api/voices/identify",
  "GET /api/clips/*/context",
  "PUT /api/clips/*/correction",
  "DELETE /api/clips/*/correction",
  "PUT /api/clips/*/reviewed",
  "DELETE /api/clips/*/reviewed",
  "PUT /api/clips/*/reviewing",
  "DELETE /api/clips/*/reviewing",
  "GET /api/clips/*/speakers",
  "GET /api/clips/*/review-video",
  "PUT /api/clips/*/speakers/*",
];

/** Throws for a route the app can never ask for, which would otherwise change nothing and say nothing. */
function known(route: string): string {
  const [method, path = ""] = route.split(" ");
  if (ROUTES.some((r) => matches(r, { method, path }))) return route;
  throw new Error(`the mock has no route "${route}"; there are ${ROUTES.join(", ")}`);
}

// Whether a route such as `GET /api/clips/*/context` names the request; `*` is one path segment.
function matches(route: string, req: Pick<Request, "method" | "path">): boolean {
  const [method, path] = route.split(" ");
  const want = path.split("/");
  const got = req.path.split("/");
  return method === req.method && want.length === got.length && want.every((part, i) => part === "*" || part === got[i]);
}

async function parseBody(req: IncomingMessage): Promise<unknown> {
  const parts: Buffer[] = [];
  for await (const part of req) parts.push(part as Buffer);
  const data = Buffer.concat(parts);
  const type = req.headers["content-type"] ?? "";
  if (data.length === 0) return null;
  if (type.startsWith("application/json")) return JSON.parse(data.toString("utf8"));
  if (!type.startsWith("multipart/form-data")) return data.toString("utf8");
  const form = await new Response(data, { headers: { "content-type": type } }).formData();
  return Object.fromEntries([...form].map(([name, v]) => [name, typeof v === "string" ? v : { file: v.name, bytes: v.size }]));
}

export class FireshareMock {
  readonly token = TOKEN;
  readonly requests: Request[] = [];
  readonly uploads: Upload[] = [];
  readonly clips = new Map<string, Clip>();
  /** When the app last reported a clip as open, by video id, until it withdraws that. */
  readonly reportedAt = new Map<string, Date>();
  username: string;
  games: Game[];
  tags: Tag[];
  persons: Person[];
  folderRules: { folder: string; game_id: number }[];
  /** What a Connect request gets when the app asks: the user's decision on the server's page. */
  connect: "approved" | "pending" | "denied" | "expired" = "approved";
  /** The app's token was deleted (Disconnect does that); every call gets 401 until it connects again. */
  tokenRevoked = false;
  /** Whether a token may read the queue; `false` as before v1.19, also in what the review states say. */
  tokenQueue: boolean;
  /** `false`: before v1.22, with no transcription and no `made_from`. So is every Fireshare without `tokenQueue`. */
  namesTranscriptions: boolean;
  readonly #uploadedClip: NonNullable<MockOptions["uploadedClip"]>;
  readonly #answers: { route: string; answer: Answer | ((req: Request) => Answer); left: number }[] = [];
  /** Parts received of each unfinished upload, by its check sum. */
  readonly #parts = new Map<string, number>();
  #corrections = 0;
  readonly #server: Server;

  constructor(o: MockOptions) {
    this.username = o.username ?? "ui-check";
    this.games = o.games ?? [{ id: 7, name: "Deadlock" }, { id: 8, name: "Make Way" }];
    this.tags = o.tags ?? [{ id: 11, name: "Ana", color: "#ff5500" }, { id: 12, name: "Ben", color: "#0088ff" }, { id: 13, name: "Cem", color: null }];
    this.persons = o.persons ?? [{ id: 1, name: "Ana" }, { id: 2, name: "Ben" }];
    this.folderRules = o.folderRules ?? [];
    this.#uploadedClip = o.uploadedClip ?? (() => ({}));
    this.tokenQueue = o.tokenQueue ?? true;
    this.namesTranscriptions = o.namesTranscriptions ?? true;
    for (const [id, clip] of Object.entries(o.clips ?? {})) this.clips.set(id, newClip(clip, this.username));
    this.#server = createServer((req, res) => {
      this.#handle(req, res).catch((e: unknown) => {
        console.error("fireshare mock:", e);
        res.writeHead(500).end(String(e));
      });
    });
  }

  get url(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  async listen(): Promise<this> {
    await new Promise<void>((resolve, reject) => this.#server.once("error", reject).listen(0, "127.0.0.1", resolve));
    return this;
  }

  close() {
    this.#server.close();
    this.#server.closeAllConnections();
  }

  // Scripts the answers of `route`, e.g. `PUT /api/clips/*/correction` (`*`: one path segment), for
  // the next `times` requests or until the returned function is called. The latest one wins.
  answer(route: string, answer: Answer | ((req: Request) => Answer), { times = Infinity } = {}): () => void {
    const entry = { route: known(route), answer, left: times };
    this.#answers.unshift(entry);
    return () => {
      entry.left = 0;
    };
  }

  /** Somebody else saves the clip's Correction (starting one if there is none): `change` edits its words. */
  saveAs(videoId: string, username: string, change: (words: Word[]) => Word[]) {
    const clip = this.clips.get(videoId);
    const current = clip && this.#effective(clip);
    if (!clip || !current) throw new Error(`the mock has no transcript of ${videoId}`);
    const persons = Object.fromEntries(current.speakers.filter((s) => s.status === "confirmed").map((s) => [s.label, s.person_id]));
    this.#store(clip, { words: change(current.words), persons }, username);
  }

  /** The requests made to `route` so far. */
  requestsTo(route: string): Request[] {
    known(route);
    return this.requests.filter((r) => matches(route, r));
  }

  async #handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://mock");
    const request: Request = { method: req.method ?? "GET", path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, body: await parseBody(req) };
    this.requests.push(request);

    const scripted = this.#answers.find((a) => a.left > 0 && matches(a.route, request));
    let answer: Answer = {};
    if (scripted) {
      scripted.left--;
      answer = typeof scripted.answer === "function" ? scripted.answer(request) : scripted.answer;
    }
    if (answer.delayMs) await new Promise((r) => setTimeout(r, answer.delayMs));
    if (answer.drop) return void req.socket.destroy();
    const replaced = answer.status !== undefined || answer.body !== undefined;
    const reply: Reply = replaced ? { status: answer.status ?? 200, body: answer.body } : this.#reply(request, req.headers.authorization);
    if (Buffer.isBuffer(reply.body)) return this.#sendVideo(res, reply.status, reply.body, { ...reply.headers, ...answer.headers }, answer);
    const text = typeof reply.body === "string";
    res.writeHead(reply.status, { "Content-Type": text ? "text/html; charset=utf-8" : "application/json", ...reply.headers, ...answer.headers });
    res.end(reply.body === undefined ? undefined : text ? reply.body : JSON.stringify(reply.body));
  }

  async #sendVideo(res: ServerResponse, status: number, body: Buffer, headers: Record<string, string>, { pause, cutAfter }: Answer) {
    res.writeHead(status, { "Content-Length": `${body.length}`, ...headers });
    const stop = pause?.after ?? cutAfter;
    if (stop === undefined) return void res.end(body);
    await new Promise((sent) => res.write(body.subarray(0, stop), sent));
    if (!pause) return void res.destroy();
    await pause.until;
    res.end(body.subarray(stop));
  }

  #reply(req: Request, authorization: string | undefined): Reply {
    const route = `${req.method} ${req.path}`;
    // The connect flow has no token yet, and pages are for the browser.
    switch (route) {
      case "POST /api/connect/start":
        return ok({ device_code: "mock-device", user_code: "MOCK-CODE", verification_path: "/connect?code=MOCK-CODE", expires_in: 600, interval: 1 });
      case "POST /api/connect/token":
        if (this.connect === "approved") this.tokenRevoked = false;
        return ok({ status: this.connect, ...(this.connect === "approved" ? { username: this.username, token: { secret: TOKEN } } : {}) });
    }
    if (!req.path.startsWith("/api/")) return { status: 200, body: `<h1>Fireshare mock</h1><p>${req.path.replace(/[<&]/g, "")}</p>` };
    if (this.tokenRevoked || authorization !== `Bearer ${TOKEN}`) return refuse(401, "Invalid API token.");
    if (!ROUTES.some((r) => matches(r, req))) return refuse(404, `The mock has no route ${route}.`);

    switch (route) {
      case "GET /api/upload/token":
        return ok({ username: this.username });
      case "DELETE /api/upload/token":
        this.tokenRevoked = true;
        return { status: 204 };
      case "GET /api/upload/token/options":
        return ok({ default_folder: "uploads", games: this.games, tags: this.tags, folder_rules: { video: this.folderRules }, persons: this.persons });
      case "GET /api/upload/token/exists": {
        const id = req.query.video_id;
        return ok(this.clips.has(id) ? { exists: true, url: `/w/${id}` } : { exists: false });
      }
      case "POST /api/upload/token/chunked":
        return this.#chunk(req.body as Record<string, string>);
      case "POST /api/clips/review-states":
        return ok({
          ...(this.tokenQueue ? { token_queue: true } : {}),
          clips: (req.body as { video_ids: string[] }).video_ids.flatMap((id) => this.#reviewState(id)),
        });
      case "GET /api/clips/awaiting-review":
        // An older server takes only its own website's session here.
        return this.tokenQueue ? ok(this.#queue()) : refuse(401, "Unauthorized");
      case "POST /api/voices/identify": {
        const excerpts = JSON.parse((req.body as { excerpts: string }).excerpts) as { id: string }[];
        return ok({ excerpts: excerpts.map(({ id }) => ({ id, match: null })) });
      }
    }
    const [, id, rest] = /^\/api\/clips\/([0-9a-f]+)\/(.+)$/.exec(req.path) ?? [];
    if (!id) return refuse(404, `The mock has no route ${route}.`);
    const clip = this.clips.get(id);
    if (!clip) return refuse(404, "Clip not found.");
    if (!clip.editable) return refuse(403, "Your account may not review this clip.");
    if (route.startsWith("GET ") && rest === "review-video") return this.#video(clip, req.headers);
    // Came with the queue for tokens.
    if (rest === "reviewing" && !this.tokenQueue) return refuse(404, `An older Fireshare has no route ${route}.`);
    return this.#clipReply(clip, id, rest, req);
  }

  /** The clip's video, or only what the app doesn't have of it. */
  #video(clip: Clip, asked: Request["headers"]): Reply {
    const video = clip.video === undefined ? sampleVideo() : clip.video;
    if (!video) return refuse(404, "There is no video file for this clip.");
    const etag = `"${createHash("sha1").update(video).digest("hex")}"`;
    const headers = { "Content-Type": "video/mp4", "Accept-Ranges": "bytes", ETag: etag };
    if (asked["if-none-match"] === etag) return { status: 304, headers };
    const from = /^bytes=(\d+)-$/.exec(asked.range ?? "")?.[1];
    if (from === undefined || (asked["if-range"] ?? etag) !== etag) return { status: 200, headers, body: video };
    if (Number(from) >= video.length) return { status: 416, headers: { ...headers, "Content-Range": `bytes */${video.length}` } };
    return { status: 206, headers: { ...headers, "Content-Range": `bytes ${from}-${video.length - 1}/${video.length}` }, body: video.subarray(Number(from)) };
  }

  #chunk(form: Record<string, string> & { blob?: unknown }): Reply {
    const received = (this.#parts.get(form.checkSum) ?? 0) + 1;
    this.#parts.set(form.checkSum, received);
    if (received < Number(form.totalChunks)) return { status: 202, body: { received } };
    this.#parts.delete(form.checkSum);
    const upload: Upload = {
      // The app's check sum is `sr`, the video id (32 hex digits) and a part of its own.
      videoId: form.checkSum.slice(2, 34),
      title: form.title ?? null,
      gameId: form.game_id ? Number(form.game_id) : null,
      tagIds: form.tag_ids ? form.tag_ids.split(",").map(Number) : [],
      folder: form.folder ?? null,
      fileName: form.fileName,
      bytes: Number(form.fileSize),
      recorderId: form.recorder_id ?? null,
      recordedAt: form.recordedAt ?? null,
      kind: form.kind ?? null,
      reason: form.reason ?? null,
      quote: form.quote ?? null,
    };
    this.uploads.push(upload);
    this.clips.set(upload.videoId, newClip({ title: upload.title, game: this.games.find((g) => g.id === upload.gameId)?.name ?? null, ...this.#uploadedClip(upload) }, this.username));
    return { status: 201, body: {} };
  }

  #reviewState(id: string) {
    const clip = this.clips.get(id);
    if (!clip?.editable) return [];
    return [{ video_id: id, scribe_status: clip.scribe, review_state: clip.reviewState, has_correction: clip.correction !== null }];
  }

  /** A Correction as the server tells it: one before v1.19, without the queue, keeps no revision either. */
  #meta(clip: Clip) {
    if (!clip.correction) return null;
    const { revision, ...meta } = clip.correction.meta;
    return this.tokenQueue ? { ...meta, revision } : meta;
  }

  /** Whether this is Fireshare 1.22 or later. */
  get #is122() {
    return this.tokenQueue && this.namesTranscriptions;
  }

  /** Who Fireshare takes for the Recorder: a Reviewer's choice over its own. */
  #recorder(clip: Clip) {
    return clip.recorderChoice === undefined ? clip.recorder : clip.recorderChoice;
  }

  /** Names what Scribe heard by its words and what they were made from; `null` without a transcript. */
  #transcription(clip: Clip): string | null {
    if (!clip.transcript) return null;
    const words = clip.transcript.words.map((w) => [w.text, w.start, w.end, w.speaker]);
    return createHash("sha256").update(JSON.stringify([clip.transcript.made_from ?? null, words])).digest("hex").slice(0, 16);
  }

  /** The refusal of a save or revert based on anything but the current Correction. */
  #outdated(clip: Clip): Reply {
    const meta = this.#meta(clip) ?? { id: null, revision: null, created_at: null, saved_by: null, saved_at: null };
    const body = { error: "The correction was changed since this version was loaded.", code: "correction_outdated", by_you: meta.saved_by?.username === this.username, ...meta };
    return { status: 409, body };
  }

  /** The transcript as the clip has it now. Who `mic` is on one from the Tracks is worked out on every read. */
  #effective(clip: Clip): Transcript | null {
    const transcript = clip.correction?.transcript ?? clip.transcript;
    if (transcript?.made_from !== "tracks") return transcript;
    // Before 1.22 a transcript is just a transcript.
    if (!this.#is122) return { ...transcript, made_from: undefined };
    return { ...transcript, speakers: transcript.speakers.map((s) => (s.label === MIC ? this.#named(s, this.#recorder(clip)) : s)) };
  }

  /** A Reviewer says who the Recorder is; naming who it is anyway chooses nothing. */
  #chooseRecorder(clip: Clip, personId: number | null) {
    if (personId !== this.#recorder(clip)) clip.recorderChoice = personId;
  }

  /** Stores a whole save as `username`'s Correction. */
  #store(clip: Clip, save: Save, username: string) {
    const before = clip.correction?.meta;
    const effective = this.#effective(clip);
    const now = new Date().toISOString();
    const meta: Correction = {
      id: before?.id ?? `c${++this.#corrections}`,
      revision: (before?.revision ?? 0) + 1,
      created_at: before?.created_at ?? now,
      saved_by: { username },
      saved_at: now,
    };
    const labels = [...new Set([...save.words.map((w) => w.speaker), ...Object.keys(save.persons)])];
    const speakers = labels.map((label) => {
      const known: Speaker = effective?.speakers.find((s) => s.label === label) ?? { label, name: null, person_id: null, status: "anonymous", score: null, has_voice: false };
      // A Correction has its own names: a Speaker it names nobody for has none.
      return this.#named(known, save.persons[label] ?? null);
    });
    // Left out, `mic` keeps its Person in every save.
    if (effective?.made_from === "tracks" && MIC in save.persons) this.#chooseRecorder(clip, save.persons[MIC]);
    clip.correction = { meta, transcript: { language: effective?.language ?? "de", speakers, words: save.words, made_from: (clip.correction?.transcript ?? clip.transcript)?.made_from } };
    if (clip.reviewState === "reviewed") {
      clip.reviewState = "awaiting_review";
      clip.heldAt = new Date();
    }
  }

  /** The clips awaiting review as the review page lists them, longest waiting first. */
  #queue() {
    return [...this.clips]
      .filter(([, c]) => c.reviewState === "awaiting_review" && c.editable)
      .sort(([a, x], [b, y]) => x.heldAt.getTime() - y.heldAt.getTime() || (a < b ? -1 : 1))
      .map(([id, c]) => ({
        video_id: id,
        title: c.title,
        game: c.game,
        duration: c.duration,
        uploader: c.uploader === null ? null : { username: c.uploader, display_name: null, name: null, avatar_url: null },
        own: c.uploader === this.username,
        held_at: c.heldAt.toISOString().replace("Z", "000+00:00"),
        saved_by: c.correction?.meta.saved_by ?? null,
        saved_at: c.correction?.meta.saved_at ?? null,
        reviewing: this.#others(c),
      }));
  }

  /** Who has the clip open, without the app's account: it is never told about itself, also not from another PC. */
  #others(clip: Clip) {
    return clip.reviewing
      .filter((name) => name !== this.username)
      .sort()
      .map((username) => ({ username, display_name: null, name: null, avatar_url: null }));
  }

  #clipReply(clip: Clip, id: string, rest: string, { method, query, body }: Request): Reply {
    const effective = this.#effective(clip);
    const me = { username: this.username };
    const now = new Date().toISOString();
    const review = () => ({ state: clip.reviewState, by: null, at: null, automatic: false, saved_by: clip.correction?.meta.saved_by ?? null, saved_at: clip.correction?.meta.saved_at ?? null });
    switch (`${method} ${rest}`) {
      case "GET context":
        return ok({
          clip: { id, title: clip.title, duration: clip.duration },
          transcript: effective
            ? {
                ...effective,
                // With a Correction the words are not the transcription's.
                ...(this.#is122 ? { transcription: clip.correction ? null : this.#transcription(clip) } : {}),
                correction: this.#meta(clip),
              }
            : {},
          audio_cues: clip.laughter.map(({ start, end }) => ({ t: start, end, source: "scribe", kind: "laughter" })),
          steps: clip.scribe ? { scribe: { status: clip.scribe } } : {},
          review: review(),
        });
      case "PUT correction": {
        const save = body as Save & { extends: string | null; revision?: number | null; transcription?: string | null };
        const current = clip.correction?.meta;
        if (save.extends && save.extends !== current?.id) return refuse(409, "The correction was reset.", "correction_reset");
        if (this.tokenQueue && save.revision !== undefined) {
          if (save.extends === null ? save.revision !== null : !Number.isInteger(save.revision)) return refuse(400, "revision must be that of the Correction in extends, or null with extends null.");
          if (save.revision !== (current?.revision ?? null)) return this.#outdated(clip);
        }
        if (this.#is122 && save.extends === null && save.transcription !== undefined && save.transcription !== this.#transcription(clip))
          return refuse(409, "The clip was transcribed again since this version was loaded.", "transcript_outdated");
        const created = !current;
        // The save that starts a Correction keeps the name of every Speaker with words that it leaves out.
        const kept = Object.fromEntries(
          (created && this.tokenQueue ? (effective?.speakers ?? []) : [])
            .filter((s) => s.status === "confirmed" && !(s.label in save.persons) && save.words.some((w) => w.speaker === s.label))
            .map((s) => [s.label, s.person_id]),
        );
        this.#store(clip, { words: save.words, persons: { ...save.persons, ...kept } }, this.username);
        return { status: created ? 201 : 200, body: { ...this.#meta(clip), ...(Object.keys(kept).length > 0 ? { kept_persons: kept } : {}) } };
      }
      case "DELETE correction": {
        const current = clip.correction?.meta;
        const based = this.tokenQueue && query.revision !== undefined;
        if (based && current && (query.revision !== String(current.revision) || (query.extends ?? current.id) !== current.id)) return this.#outdated(clip);
        clip.correction = null;
        clip.recorderChoice = undefined;
        clip.reviewState = "awaiting_review";
        return { status: 204 };
      }
      case "PUT reviewed":
      case "DELETE reviewed":
        clip.reviewState = method === "PUT" ? "reviewed" : "awaiting_review";
        if (method === "DELETE") clip.heldAt = new Date();
        return ok({ ...review(), by: me, at: now });
      case "PUT reviewing": {
        const reviewing = this.#others(clip);
        const reported = !((body as { only_if_free?: boolean } | null)?.only_if_free && reviewing.length > 0);
        if (reported) this.reportedAt.set(id, new Date());
        return ok({ reported, reviewing });
      }
      case "DELETE reviewing":
        this.reportedAt.delete(id);
        return { status: 204 };
      case "GET speakers":
        return ok({ speakers: effective?.speakers ?? [], persons: this.persons });
    }
    const label = /^speakers\/(\w+)$/.exec(rest)?.[1];
    const speaker = effective?.speakers.find((s) => s.label === label);
    if (method !== "PUT" || !label) return refuse(404, `The mock has no route ${method} /api/clips/*/${rest}.`);
    if (!speaker) return refuse(404, "Speaker not found.");
    const personId = (body as { person_id: number | null }).person_id;
    if (personId !== null && !this.persons.some((p) => p.id === personId)) return refuse(404, "Person not found.");
    // On a Transcript from the Tracks `speaker` is a copy, and `mic` the Recorder.
    const stored = (clip.correction?.transcript ?? clip.transcript)!.speakers.find((s) => s.label === label)!;
    if (effective?.made_from === "tracks" && label === MIC) this.#chooseRecorder(clip, personId);
    Object.assign(speaker, this.#named(speaker, personId));
    Object.assign(stored, speaker);
    if (!this.tokenQueue) return ok(speaker);
    // A name written into a Correction is a save of it.
    const meta = clip.correction?.meta;
    const previous = meta && meta.saved_by.username !== this.username ? meta.saved_by : null;
    if (meta) Object.assign(meta, { revision: meta.revision + 1, saved_by: me, saved_at: now });
    return ok({ ...speaker, correction: this.#meta(clip), previous_saved_by: previous });
  }

  /** `speaker` confirmed as the Person, or without one: a suggestion stays, a confirmed name goes. */
  #named(speaker: Speaker, personId: number | null): Speaker {
    const person = this.persons.find((p) => p.id === personId);
    if (person) return { ...speaker, name: person.name, person_id: person.id, status: "confirmed", score: null };
    if (speaker.status === "suggested") return { ...speaker };
    return { ...speaker, name: null, person_id: null, status: "anonymous", score: null };
  }
}

/** Starts a fake Fireshare on a free local port. `withApp` stops it. */
export const mockFireshare = (options: MockOptions = {}): Promise<FireshareMock> => new FireshareMock(options).listen();
