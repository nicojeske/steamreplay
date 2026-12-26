import type { Span } from "../../lib/correctionModel";
import { followLevel } from "../../state/volume";
import type { LoopSound } from "./loopPlayer";
import { loopRound, SAMPLE_RATE, type Sound } from "./loopRound";

/** Decoded on both sides of the words, so that dragging an edge or going to the next word needs nothing new. */
const MARGIN_S = 5;
/** A stopped sound fades out for this long, as a hard cut would click. */
const STOP_S = 0.005;
/** Between the call and the sound: enough for the audio thread to start it whole. */
const LEAD_S = 0.02;
/** So long after the last loop the output is let go. */
const IDLE_MS = 2_000;

/**
 * The loop's sound out of `load`, played by the browser's audio clock: a round is one buffer that repeats, so its
 * start, its end and the silence are exact to the sample. `onFail`: it can't be loaded, and nothing plays. Follows the
 * volume and mute of the players.
 */
export function createLoopSound(load: (from: number, to: number) => Promise<Sound>, onFail: (e: unknown) => void): LoopSound & { dispose: () => void } {
  let output: { ctx: AudioContext; level: GainNode; unfollow: () => void } | null = null;
  let idle = 0;
  /** What was loaded last, or is being loaded. */
  let loaded: { from: number; to: number; sound: Promise<Sound>; ready: Sound | null } | null = null;
  /** The loop wanted now, and once it sounds, since when on the audio clock. */
  let current: { fade: GainNode; source: AudioBufferSourceNode; since: number } | object | null = null;

  const open = () => {
    if (output) return output;
    const ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
    const level = ctx.createGain();
    level.connect(ctx.destination);
    const unfollow = followLevel((v) => (level.gain.value = v));
    return (output = { ctx, level, unfollow });
  };
  const begin = (sound: Sound, span: Span, rate: number, from: number) => {
    const { ctx, level } = open();
    const round = loopRound(sound, span, rate);
    const buffer = ctx.createBuffer(round.length, round[0].length, SAMPLE_RATE);
    round.forEach((c, i) => buffer.copyToChannel(c, i));
    const source = new AudioBufferSourceNode(ctx, { buffer, loop: true });
    const fade = ctx.createGain();
    source.connect(fade).connect(level);
    void ctx.resume();
    const since = ctx.currentTime + LEAD_S;
    source.start(since, from);
    current = { source, fade, since };
  };
  const stop = () => {
    if (output && current && "source" in current) {
      const { source, fade } = current;
      const now = output.ctx.currentTime;
      fade.gain.setValueAtTime(1, now);
      fade.gain.linearRampToValueAtTime(0, now + STOP_S);
      source.stop(now + STOP_S);
      window.clearTimeout(idle);
      const { ctx } = output;
      idle = window.setTimeout(() => void ctx.suspend(), IDLE_MS);
    }
    current = null;
  };

  return {
    play(span, rate, from) {
      stop();
      window.clearTimeout(idle);
      if (!loaded || loaded.from > span.start || loaded.to < span.end) {
        const [a, b] = [Math.max(0, span.start - MARGIN_S), span.end + MARGIN_S];
        const mine = { from: a, to: b, sound: load(a, b), ready: null as Sound | null };
        loaded = mine;
        mine.sound.then(
          (s) => (mine.ready = s),
          () => loaded === mine && (loaded = null),
        );
      }
      if (loaded.ready) return begin(loaded.ready, span, rate, from);
      const mine = (current = {});
      loaded.sound.then(
        (s) => current === mine && begin(s, span, rate, from),
        (e: unknown) => current === mine && onFail(e),
      );
    },
    stop,
    heard() {
      if (!output || !current || !("since" in current)) return 0;
      const { ctx } = output;
      return Math.max(0, ctx.currentTime - current.since - (ctx.outputLatency || 0));
    },
    dispose() {
      stop();
      window.clearTimeout(idle);
      output?.unfollow();
      void output?.ctx.close();
      output = null;
      loaded = null;
    },
  };
}
