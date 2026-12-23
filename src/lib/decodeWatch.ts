/** Playing this long without a single decoded frame means the webview shows no picture. */
const NO_FRAMES_S = 1.5;
/** Over this much playback, fewer decoded frames per second than `MIN_FPS` means a stutter. */
const SLOW_WINDOW_S = 3;
const MIN_FPS = 20;

export type DecodeProblem = { kind: "decode" | "slow"; reason: string };

/** Judges from the count of decoded frames whether a playing video can be watched. */
export function createDecodeWatch() {
  /** Time and decoded frames when playback last started or landed after a jump. */
  let since: { t: number; frames: number } | null = null;
  return {
    /** Playback starts, or goes on after a jump, at `t`. */
    start(t: number, frames: number) {
      since = { t, frames };
    },
    /** A jump began: the time is the new one already, the frames are still the old ones. */
    pause() {
      since = null;
    },
    check(t: number, frames: number, rate: number): DecodeProblem | null {
      if (!since) return null;
      // WebKitGTK counts from 0 again after a jump, sometimes only after "seeked".
      if (frames < since.frames) since = { t, frames };
      const played = t - since.t;
      const fps = (frames - since.frames) / played;
      if (played > NO_FRAMES_S && frames === since.frames) return { kind: "decode", reason: "no video frames decoded" };
      // Sped up, a player drops frames that it would show at 1×.
      if (rate <= 1 && played > SLOW_WINDOW_S && fps < MIN_FPS) return { kind: "slow", reason: `${fps.toFixed(0)} frames per second` };
      return null;
    },
  };
}
