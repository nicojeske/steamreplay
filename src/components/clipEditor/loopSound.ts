import { applyVolume, followVolume } from "../../state/volume";
import type { LoopSound } from "./loopPlayer";
import { LEAD_S, loopRound, SAMPLE_RATE, wavOf, type Sound } from "./loopRound";

/** Decoded on both sides of the words, so that dragging an edge or going to the next word needs nothing new. */
const MARGIN_S = 5;
/** The rounds are written one after the other up to this length: where the player starts over, the silence gets a little longer. */
const FILE_S = 20;

/**
 * The loop's sound out of `load`, played by an audio element. What it plays is cut to the sample beforehand
 * (`loopRound`), so it doesn't matter how exactly the element starts, stops or keeps its speed. `onFail`: it can't be
 * loaded or played.
 *
 * Not the Web Audio API: on Linux the sound server gives a new stream the volume and mute the app's last one had, and
 * nothing can take them off a stream of that API. Of a media element they are set (`applyVolume`).
 */
export function createLoopSound(load: (from: number, to: number) => Promise<Sound>, onFail: (e: unknown) => void): LoopSound & { dispose: () => void } {
  const audio = new Audio();
  audio.loop = true;
  applyVolume(audio);
  const unfollow = followVolume(() => audio);
  /** What was loaded last, or is being loaded. */
  let loaded: { from: number; to: number; sound: Promise<Sound>; ready: Sound | null } | null = null;
  /** The loop wanted now: how long a round is, where the first one starts, whether the element has it, and whether it got to the words. */
  let current: { roundS: number; from: number; url: string | null; begun: boolean } | null = null;

  const stop = () => {
    audio.pause();
    if (current?.url) URL.revokeObjectURL(current.url);
    current = null;
  };
  audio.addEventListener("error", () => {
    if (current?.url) onFail(new Error(audio.error?.message || "the player can't play its sound"));
  });

  return {
    play(span, rate, from) {
      stop();
      const mine = (current = { roundS: 0, from, url: null as string | null, begun: false });
      const begin = (sound: Sound) => {
        const round = loopRound(sound, span, rate);
        mine.roundS = round[0].length / SAMPLE_RATE;
        mine.url = URL.createObjectURL(new Blob([wavOf(round, Math.max(1, Math.floor(FILE_S / mine.roundS)))], { type: "audio/wav" }));
        audio.src = mine.url;
        if (from > 0) audio.currentTime = LEAD_S + from;
        void audio.play().catch(() => {});
      };
      if (!loaded || loaded.from > span.start || loaded.to < span.end) {
        const [a, b] = [Math.max(0, span.start - MARGIN_S), span.end + MARGIN_S];
        const asked = { from: a, to: b, sound: load(a, b), ready: null as Sound | null };
        loaded = asked;
        asked.sound.then(
          (s) => (asked.ready = s),
          () => loaded === asked && (loaded = null),
        );
      }
      if (loaded.ready) return begin(loaded.ready);
      loaded.sound.then(
        (s) => current === mine && begin(s),
        (e: unknown) => current === mine && onFail(e),
      );
    },
    stop,
    at() {
      if (!current) return 0;
      const { roundS, from, url } = current;
      const t = url ? audio.currentTime : 0;
      current.begun ||= t >= LEAD_S + from;
      return current.begun ? (t - LEAD_S + roundS) % roundS : from;
    },
    dispose() {
      stop();
      unfollow();
      // As with the video: an element keeps its GStreamer pipeline until it is emptied.
      audio.removeAttribute("src");
      audio.load();
      loaded = null;
    },
  };
}
