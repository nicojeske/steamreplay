import type { Span } from "../../lib/correctionModel";
import type { SpanVideo } from "./spanPlayer";

/** The silence between two repeats, whatever the speed. */
export const LOOP_GAP_S = 0.4;

/** While its times keep changing (an edge is dragged), the loop starts again at most this often: else nothing but the silence before the words would be heard. */
const RESTART_MS = 700;

/** The picture may be this far from the sound: a seek for every frame would only keep the PC busy. */
const PICTURE_S = 0.04;

/** During the silence the playhead stands this much before the words' end, still on the last of them. */
const END_S = 0.001;

/** The sound of a loop. Its clock, not the video's, says where the loop is. */
export type LoopSound = {
  /** Plays `LOOP_GAP_S` of silence, then the clip's `span` at `rate`, over and over; the first time from `offset` seconds into the words. Replaces what plays. */
  play: (span: Span, rate: number, offset: number) => void;
  /** Quiet at once. */
  stop: () => void;
  /** The second heard, counted from the start of the words, with the silence after them; play's `offset` until the first words sound. */
  at: () => number;
};

type Args = {
  sound: LoopSound;
  /** The picture, which follows the sound. */
  video: SpanVideo & { seeking: boolean };
  /** Milliseconds of any clock. */
  now: () => number;
  /** The playhead and whether it plays, on every change. */
  show: (at: { t: number; playing: boolean }) => void;
};

/** `lent`: the video plays something else meanwhile. */
type Mode = "playing" | "paused" | "lent";

export type LoopPlayer = ReturnType<typeof createLoopPlayer>;

/**
 * Repeats the selected words while it is switched on: their span, a short silence, the span again. It has the
 * video to itself then (`owns`): the video element stops up to 25 ms late (#209), so the sound is the clip's own, decoded
 * (`loopSound.ts`), and the video stays paused, without a sound, and is moved to the playhead as fast as it can. New
 * times or another selection start it again. Without a selection it waits, and the video plays as ever.
 */
export function createLoopPlayer({ sound, video, now, show }: Args) {
  let on = false;
  let span: Span | null = null;
  /** Names the words of `span`. */
  let words = "";
  let rate = 1;
  let mode: Mode = "playing";
  /** Where the playhead is, or would go on from. */
  let t = 0;
  /** The playhead until the words start again, after a seek to somewhere else. */
  let away: number | null = null;
  let restarted = -Infinity;
  /** The times changed too soon after the last restart; `tick` does the next one. */
  let due = false;

  const owns = () => on && span !== null && mode !== "lent";
  const wordsS = (s: Span) => (s.end - s.start) / rate;
  /** The picture at the playhead. One seek after the other: a slow one would never end if the next replaced it. */
  const followPicture = () => {
    if (!video.seeking && Math.abs(video.currentTime - t) > PICTURE_S) video.currentTime = t;
  };

  /** Plays the round from second `at` of the clip; from its silence if that isn't in the words. */
  const start = (at: number) => {
    if (!span) return;
    const inWords = at >= span.start && at < span.end;
    mode = "playing";
    due = false;
    t = at;
    away = inWords ? null : at;
    video.pause();
    sound.play(span, rate, inWords ? (at - span.start) / rate : wordsS(span));
    followPicture();
    show({ t, playing: true });
  };
  const restart = () => {
    if (span) start(span.start);
  };
  /** Quiet, the picture at the playhead. */
  const halt = () => {
    due = false;
    sound.stop();
    video.currentTime = t;
    show({ t, playing: false });
  };

  return {
    /** The loop has the video: its own playing, pausing and seeking mean nothing. */
    get owns() {
      return owns();
    },
    get playing() {
      return owns() && mode === "playing";
    },
    /** There are words to loop, whether they play or not. */
    get ready() {
      return on && span !== null;
    },
    /** Switching it on starts playing, unless `paused`. */
    switchTo(next: boolean, paused = false) {
      if (next === on) return;
      const owned = owns();
      on = next;
      mode = on && span && paused ? "paused" : "playing";
      if (!on) {
        if (owned) halt();
      } else if (mode === "playing") restart();
      else t = video.currentTime;
    },
    /** The selected words' span as it is shown now, `null` without any; `of` names the words. */
    setSpan(next: Span | null, of = "") {
      const same = of === words;
      words = of;
      if (next?.start === span?.start && next?.end === span?.end) return;
      const owned = owns();
      span = next;
      if (!on) return;
      if (!next) {
        if (owned) halt();
        mode = "playing";
        return;
      }
      if (mode === "paused") {
        // Not left where it was: typed words would take a playhead past them for their end.
        t = next.start;
        halt();
        return;
      }
      if (same && owned && now() - restarted < RESTART_MS) {
        due = true;
        return;
      }
      restarted = now();
      restart();
    },
    setRate(next: number) {
      if (next === rate) return;
      rate = next;
      if (owns() && mode === "playing") restart();
    },
    /** Pauses, or goes on where it was; after the words, with their start. */
    toggle() {
      if (!span || !on) return;
      if (mode === "playing") {
        mode = "paused";
        halt();
      } else start(mode === "paused" && t >= span.start && t < span.end - 2 * END_S ? t : span.start);
    },
    /** From the start of the words, also if it was paused. */
    restart,
    /** Somebody moved the playhead to `at`. */
    seek(at: number) {
      if (!owns()) return;
      if (mode === "playing") return start(at);
      t = at;
      video.currentTime = at;
      show({ t, playing: false });
    },
    /** Lets the video play something else, until the loop is wanted again. The video isn't touched: the event of a seek would arrive in the middle of that. */
    lend() {
      if (!owns()) return;
      due = false;
      mode = "lent";
      sound.stop();
    },
    /** Call on every frame while it plays. */
    tick() {
      if (!span || !owns() || mode !== "playing") return;
      if (due && now() - restarted >= RESTART_MS) {
        restarted = now();
        return restart();
      }
      const into = sound.at();
      const inWords = into < wordsS(span);
      if (inWords) away = null;
      t = inWords ? span.start + into * rate : (away ?? Math.max(span.start, span.end - END_S));
      followPicture();
      show({ t, playing: true });
    },
    dispose() {
      if (owns()) halt();
      on = false;
    },
  };
}
