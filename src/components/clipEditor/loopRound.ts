import type { Span } from "../../lib/correctionModel";
import { LOOP_GAP_S } from "./loopPlayer";
import { stretch } from "./timeStretch";

/** Of the sound the backend sends (`EXCERPT_RATE` in `media/audio.rs`), and so of the loop's. */
export const SAMPLE_RATE = 48_000;
/** The words fade in and out for this long, as a hard cut would click. */
const FADE_S = 0.002;
/** This much of the silence stands before the words, so that nothing of them is lost where the sound starts or starts over: WebKitGTK was seen to skip 50 ms there. */
export const LEAD_S = 0.1;

/** A stretch of the clip's sound from second `from` on, by channel. */
export type Sound = { from: number; channels: Float32Array<ArrayBuffer>[] };

/** The backend's answer: 16-bit samples, left and right in turn. */
export function soundFrom(pcm: ArrayBuffer, from: number): Sound {
  const both = new Int16Array(pcm, 0, 2 * Math.floor(pcm.byteLength / 4));
  const channel = (c: number) => Float32Array.from({ length: both.length / 2 }, (_, i) => both[2 * i + c] / 32_768);
  return { from, channels: [channel(0), channel(1)] };
}

/** The samples of one round: `LEAD_S` of silence, the words of `span`, sample by sample from its start to its end, at `rate`, then the rest of the silence. */
export function loopRound(sound: Sound, span: Span, rate: number): Float32Array<ArrayBuffer>[] {
  const first = Math.round((span.start - sound.from) * SAMPLE_RATE);
  const count = Math.round((span.end - span.start) * SAMPLE_RATE);
  const words = sound.channels.map((c) => {
    const cut = new Float32Array(count);
    cut.set(c.subarray(Math.max(0, first), Math.max(0, first + count)));
    return cut;
  });
  const fade = Math.round(FADE_S * SAMPLE_RATE);
  return stretch(words, rate).map((w) => {
    const round = new Float32Array(w.length + Math.round(LOOP_GAP_S * SAMPLE_RATE));
    const lead = Math.round(LEAD_S * SAMPLE_RATE);
    round.set(w, lead);
    for (let i = 0; i < Math.min(fade, w.length / 2); i++) {
      round[lead + i] *= i / fade;
      round[lead + w.length - 1 - i] *= i / fade;
    }
    return round;
  });
}

/** The round in `channels`, `times` times in a row, as a WAV file for a media element. */
export function wavOf(channels: readonly Float32Array[], times: number): ArrayBuffer {
  const samples = channels[0].length;
  const bytes = samples * channels.length * 2;
  const file = new ArrayBuffer(44 + bytes * times);
  const head = new DataView(file);
  const text = (at: number, t: string) => [...t].forEach((c, i) => head.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  head.setUint32(4, 36 + bytes * times, true);
  text(8, "WAVEfmt ");
  head.setUint32(16, 16, true);
  head.setUint16(20, 1, true); // PCM
  head.setUint16(22, channels.length, true);
  head.setUint32(24, SAMPLE_RATE, true);
  head.setUint32(28, SAMPLE_RATE * channels.length * 2, true);
  head.setUint16(32, channels.length * 2, true);
  head.setUint16(34, 16, true);
  text(36, "data");
  head.setUint32(40, bytes * times, true);
  const data = new Int16Array(file, 44);
  const one = data.subarray(0, samples * channels.length);
  channels.forEach((c, ch) => c.forEach((v, i) => (one[i * channels.length + ch] = Math.max(-32_768, Math.min(32_767, Math.round(v * 32_768))))));
  for (let n = 1; n < times; n++) data.set(one, n * one.length);
  return file;
}
