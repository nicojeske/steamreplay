import { convertFileSrc } from "@tauri-apps/api/core";
import type { TrackStream } from "./tracks";

/** `replay://localhost/` on Linux, `http://replay.localhost/` on Windows. */
const BASE = convertFileSrc("", "replay");

/** Whether `replay` is a scheme of its own here, as in WebKitGTK, and not `http:` as in WebView2. */
export const REPLAY_IS_CUSTOM_SCHEME = BASE.startsWith("replay:");

/** URL of preview segment `s` (served by `media/preview/protocol.rs`). */
export function previewUrl(id: string, s: number): string {
  return `${BASE}preview/${encodeURIComponent(id)}/${s}.mp4`;
}

/** URL of a raw DASH file: video, audio or the stream of one of Nightcap's Tracks, init segment or chunk number (direct playback). */
export function chunkUrl(id: string, kind: "v" | "a" | TrackStream, chunk: number | "init"): string {
  return `${BASE}chunk/${encodeURIComponent(id)}/${kind}/${chunk}.m4s`;
}

/** URL of the library thumbnail of a session (served by `media/thumbs.rs`). */
export function thumbnailUrl(id: string): string {
  return `${BASE}thumb/${encodeURIComponent(id)}.jpg`;
}

/** URL of the hover frame of chunk index `k` (from video time 0) of an open session (`media/thumbs.rs`). */
export function frameUrl(id: string, k: number): string {
  return `${BASE}frame/${encodeURIComponent(id)}/${k}.jpg`;
}

/** URL of the local clip file the clip editor opened as number `n` (served by `media/review_clip.rs`). */
export function reviewClipUrl(n: number): string {
  return `${BASE}clip/${n}.mp4`;
}

/** URL of the sound of the clip file at `path` from ms `from` to `to` (served by `media/preview/protocol.rs`). */
export function clipSoundUrl(path: string, from: number, to: number): string {
  return `${BASE}sound/${encodeURIComponent(path)}/${from}-${to}.pcm`;
}
