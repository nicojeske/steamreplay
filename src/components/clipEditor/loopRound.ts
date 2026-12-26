import type { Span } from "../../lib/correctionModel";
import { LOOP_GAP_S } from "./loopPlayer";
import { stretch } from "./timeStretch";

/** Of the sound the backend sends (`EXCERPT_RATE` in `media/audio.rs`), and so of the loop's. */
export const SAMPLE_RATE = 48_000;
/** The words fade in and out for this long, as a hard cut would click. */
const FADE_S = 0.002;

/** A stretch of the clip's sound from second `from` on, by channel. */
export type Sound = { from: number; channels: Float32Array<ArrayBuffer>[] };

/** The backend's answer: 16-bit samples, left and right in turn. */
export function soundFrom(pcm: ArrayBuffer, from: number): Sound {
  const both = new Int16Array(pcm, 0, 2 * Math.floor(pcm.byteLength / 4));
  const channel = (c: number) => Float32Array.from({ length: both.length / 2 }, (_, i) => both[2 * i + c] / 32_768);
  return { from, channels: [channel(0), channel(1)] };
}

/** The samples of one round: the words of `span`, sample by sample from its start to its end, at `rate`, then the silence. */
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
    round.set(w);
    for (let i = 0; i < Math.min(fade, w.length / 2); i++) {
      round[i] *= i / fade;
      round[w.length - 1 - i] *= i / fade;
    }
    return round;
  });
}
