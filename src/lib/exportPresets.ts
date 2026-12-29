import { ORIGINAL_OPTS, type ExportPreset, type EncodeOpts, type VideoCodec } from "../bindings";

/** Export presets. `custom` takes the options from "Advanced". */
export const PRESETS: Record<Exclude<ExportPreset, "custom">, { label: string; opts: EncodeOpts }> = {
  discord: {
    label: "Discord (10 MB)",
    opts: { codec: "h264", maxHeight: 720, fps: 60, crop16x9: false, target: { kind: "maxSizeMb", mb: 10 } },
  },
  discordNitro: {
    label: "Discord Nitro (500 MB)",
    opts: { codec: "h264", maxHeight: 1080, fps: 60, crop16x9: false, target: { kind: "maxSizeMb", mb: 500 } },
  },
  original: {
    label: "Original quality",
    // Defined in Rust: approving a highlight cuts its clip with it too.
    opts: ORIGINAL_OPTS,
  },
};

export const PRESET_ORDER: ExportPreset[] = ["discord", "discordNitro", "original", "custom"];

export function presetLabel(p: ExportPreset): string {
  return p === "custom" ? "Custom" : PRESETS[p].label;
}

export const CODEC_LABELS: Record<VideoCodec, string> = { h264: "H.264", hevc: "HEVC", av1: "AV1" };

/** Mirrors `encoders::AUDIO_KBPS`, `TRACK_KBPS` and `MIN_VIDEO_KBPS` in Rust. */
const AUDIO_KBPS = 160;
const TRACK_KBPS = 128;
export const MIN_VIDEO_KBPS = 300;

/** The bitrate of a clip's sound: the Mix alone, or with Tracks the five streams. Mirrors `ClipSound::kbps`. */
export const soundKbps = (hasTracks: boolean) => (hasTracks ? 5 * TRACK_KBPS : AUDIO_KBPS);

/** Video bitrate that keeps `mb` megabytes for `durS`. Mirrors `encoders::size_kbps`. */
export function videoKbps(mb: number, durS: number, audioKbps = AUDIO_KBPS): number {
  return (mb * 8 * 1000 * 0.95) / Math.max(durS, 0.001) - audioKbps;
}

/** The longest clip, in whole seconds, that fits in `mb` megabytes: its video still gets `MIN_VIDEO_KBPS`. */
export function maxLengthS(mb: number, audioKbps = AUDIO_KBPS): number {
  let s = Math.floor(videoKbps(mb, 1, 0) / (MIN_VIDEO_KBPS + audioKbps));
  // The division can round up past what `videoKbps` accepts.
  while (s > 0 && videoKbps(mb, s, audioKbps) < MIN_VIDEO_KBPS) s -= 1;
  return s;
}

/** More than 1 % wider than 16:9, so a centre crop makes sense. Mirrors `export::filter_chain`. */
export function isWiderThan16x9(w: number | null | undefined, h: number | null | undefined): boolean {
  return !!w && !!h && w * 9 > h * 16 * 1.01;
}
