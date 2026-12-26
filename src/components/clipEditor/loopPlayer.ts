import type { Span } from "../../lib/correctionModel";
import type { SpanVideo } from "./spanPlayer";

/** The silence between two repeats, whatever the speed. */
export const LOOP_GAP_S = 0.4;

/** While its times keep changing (an edge is dragged), the loop starts again at most this often: else only its first moment would be heard. */
const RESTART_MS = 120;

/** The sound of a loop. Its clock, not the video's, says where the loop is. */
export type LoopSound = {
  /** Plays the clip's `span` at `rate`, then `LOOP_GAP_S` of silence, over and over; the first time from `from` seconds into that round. Replaces what plays. */
  play: (span: Span, rate: number, from: number) => void;
  /** Quiet at once. */
  stop: () => void;
  /** For how many seconds the sound started last has been heard; 0 while it is on its way. */
  heard: () => number;
};

type Args = {
  sound: LoopSound;
  /** The picture, which follows the sound. */
  video: SpanVideo;
  /** Takes the video its own sound, or gives it back. */
  silence: (silent: boolean) => void;
  /** Milliseconds of any clock. */
  now: () => number;
  /** The playhead and whether it plays, on every change. */
  show: (at: { t: number; playing: boolean }) => void;
};

/** `lent`: the video plays something else meanwhile. */
type Mode = "playing" | "paused" | "lent";

export type LoopPlayer = ReturnType<typeof createLoopPlayer>;

/**
 * Repeats the selected words while it is switched on: their stretch, a short silence, the stretch again. It has the
 * video to itself then (`owns`), muted: the video element stops up to 25 ms late (#209), so the sound is the clip's own,
 * decoded (`loopSound.ts`), and the picture follows as well as it can. New times or another selection start it again.
 * Without a selection it waits, and the video plays as ever.
 */
export function createLoopPlayer({ sound, video, silence, now, show }: Args) {
  let on = false;
  let span: Span | null = null;
  let rate = 1;
  let mode: Mode = "playing";
  /** Where the playhead is, or would go on from. */
  let t = 0;
  /** Seconds into the round the sound started at. */
  let from = 0;
  /** The playhead until the words start again, after a seek to somewhere else. */
  let away: number | null = null;
  /** What the picture was last told: the round, and whether it is in the words. */
  let picture = { round: 0, inWords: false };
  let restarted = -Infinity;
  /** The times changed too soon after the last restart; `tick` does the next one. */
  let due = false;

  const owns = () => on && span !== null && mode !== "lent";
  const wordsS = (s: Span) => (s.end - s.start) / rate;
  const movePicture = (to: number, nearly = 0.001) => {
    if (Math.abs(video.currentTime - to) > nearly) video.currentTime = to;
  };
  const showPicture = (round: number, inWords: boolean, at: number) => {
    picture = { round, inWords };
    if (inWords) {
      // It waits at the start already, and by now the words are a frame or two further.
      movePicture(at, 0.05);
      void Promise.resolve(video.play()).catch(() => {});
    } else {
      video.pause();
      movePicture(at);
    }
  };

  /** Plays the round from second `at` of the clip; from its silence if that isn't in the words. */
  const start = (at: number) => {
    if (!span) return;
    const inWords = at >= span.start && at < span.end;
    mode = "playing";
    due = false;
    t = at;
    away = inWords ? null : at;
    from = inWords ? (at - span.start) / rate : wordsS(span);
    silence(true);
    sound.play(span, rate, from);
    showPicture(0, inWords, at);
    show({ t, playing: true });
  };
  const restart = () => {
    if (span) start(span.start);
  };
  /** Quiet, the picture at the playhead. */
  const halt = () => {
    due = false;
    sound.stop();
    video.pause();
    movePicture(t);
    show({ t, playing: false });
  };
  /** Gives the video back. */
  const release = () => {
    halt();
    silence(false);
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
        if (owned) release();
      } else if (mode === "playing") restart();
      else {
        silence(true);
        t = video.currentTime;
      }
    },
    /** The selected words' stretch as it is shown now, `null` without any. */
    setSpan(next: Span | null) {
      if (next?.start === span?.start && next?.end === span?.end) return;
      const owned = owns();
      span = next;
      if (!on) return;
      if (!next) {
        if (owned) release();
        mode = "playing";
        return;
      }
      if (mode === "paused") {
        t = next.start;
        return;
      }
      if (owned && now() - restarted < RESTART_MS) {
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
      } else start(mode === "paused" && t >= span.start && t < span.end ? t : span.start);
    },
    /** From the start of the words, also if it was paused. */
    restart,
    /** Somebody moved the playhead to `at`. */
    seek(at: number) {
      if (!owns()) return;
      if (mode === "playing") return start(at);
      t = at;
      movePicture(at);
      show({ t, playing: false });
    },
    /** Lets the video play something else, until the loop is wanted again. The video isn't touched: events of a pause or a seek would arrive in the middle of that. */
    lend() {
      if (!owns()) return;
      due = false;
      mode = "lent";
      sound.stop();
      silence(false);
    },
    /** Call on every frame while it plays. */
    tick() {
      if (!span || !owns() || mode !== "playing") return;
      if (due && now() - restarted >= RESTART_MS) {
        restarted = now();
        return restart();
      }
      const words = wordsS(span);
      const at = from + sound.heard();
      const round = Math.floor(at / (words + LOOP_GAP_S));
      const into = at - round * (words + LOOP_GAP_S);
      const inWords = into < words;
      if (inWords) away = null;
      t = inWords ? span.start + into * rate : (away ?? span.end);
      if (round !== picture.round || inWords !== picture.inWords) showPicture(round, inWords, inWords ? t : span.start);
      show({ t, playing: true });
    },
    dispose() {
      if (owns()) release();
      on = false;
    },
  };
}
