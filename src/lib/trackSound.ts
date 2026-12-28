import type { TrackChunks, TrackVolumes } from "../bindings";
import { followVolume, setVolumeShare } from "../state/volume";
import { isBuffered, PAUSE_HOLD_MS } from "./mediaElement";
import { MsePlayer, trackSource } from "./msePlayer";
import { isMix, trackGain, TRACKS, type TrackKey } from "./tracks";

/**
 * Sound this far ahead of the picture, or this far behind it, is put right (s of listening). People notice early sound
 * sooner, from 45 ms on; but WebKitGTK starts sound in steps of 42 ms, so a tighter limit would put it right for ever.
 */
const EARLY_S = 0.06;
const LATE_S = 0.12;
/** A Track this far off (s of listening) doesn't run at the speed it was given. */
const WRONG_SPEED_S = 0.5;
/** How often the Tracks are compared with the picture (ms), and how many of the last times count: a single one can be 50 ms wrong. */
const CHECK_MS = 200;
const CHECKS = 5;
/** How long after a start, a seek or a new speed a Track's time says nothing yet (ms). */
const SETTLE_MS = 400;
/** Putting it right is a short hiccup, so after this many in a row it waits this long before the next (ms). */
const MAX_FIXES = 3;
const FIX_PAUSE_MS = 30_000;

type Track = { key: TrackKey; el: HTMLMediaElement; player: MsePlayer; stopVolume: () => void };

type Options = {
  id: string;
  chunks: TrackChunks;
  volumes: TrackVolumes;
  /** Where the video is, or is on its way to (s). */
  at: number;
  /** The player of the video. */
  main: { readonly seeking: boolean; seek: (t: number) => void; play: () => void; pause: () => void };
  /** The Tracks can't be played; the video has its own sound again. */
  onFailed: (message: string) => void;
};

/**
 * Plays Nightcap's four Tracks beside the video, each at its own volume, in place of the video's own
 * sound, the Mix: that one goes silent as soon as the Tracks play.
 *
 * Each Track is an audio element with the Track's own chunks, and follows the video: it plays, pauses,
 * seeks and changes speed with it. Compared in the app with two other ways (#212): mixing the chunks
 * anew for each volume and swapping them in the video's SourceBuffer was heard 0.1 to 0.2 s late, with
 * a dropout at each step of a slider; decoding them into Web Audio ran 50 to 70 ms behind the picture and
 * by up to 160 ms off at other speeds. The elements change at once and without a gap, and don't drift
 * apart. Where they do run off, as after a new speed, video and Tracks are sent to the same time together:
 * a Track moved alone starts up to 130 ms early.
 */
export class TrackSound {
  private readonly tracks: Track[];
  private readonly timer: ReturnType<typeof setInterval>;
  /** The Tracks are heard, not the Mix. */
  private heard = false;
  private failed = false;
  /** The Tracks' times count again from here on (`performance.now()`). */
  private settledAt = 0;
  /** The last comparisons: how far each Track was ahead (s of listening), those without sound there as 0. */
  private offs: number[][] = [];
  /** When it was put right lately (`performance.now()`). */
  private fixes: number[] = [];
  private pausedAt = -Infinity;
  /** The speed changed: video and Tracks have to be sent to one time once they run at it. */
  private newRate = false;

  constructor(
    private readonly video: HTMLVideoElement,
    private readonly opts: Options,
    newElement: () => HTMLMediaElement = () => new Audio(),
  ) {
    this.tracks = TRACKS.map(({ key, stream }) => {
      const el = newElement();
      setVolumeShare(el, 0);
      el.playbackRate = video.playbackRate;
      el.defaultPlaybackRate = video.playbackRate;
      const player = new MsePlayer(el, {
        id: opts.id,
        source: trackSource(opts.id, opts.chunks, stream),
        onStatus: (s) => {
          if (s.kind === "error") this.fail(s.message);
          else this.check();
        },
      });
      el.addEventListener("pause", this.onTrackPause);
      el.addEventListener("play", this.onTrackPlay);
      return { key, el, player, stopVolume: followVolume(() => el) };
    });
    for (const e of FOLLOWED) video.addEventListener(e, this.follow);
    video.addEventListener("pause", this.onPause);
    video.addEventListener("seeking", this.onSeeking);
    video.addEventListener("ratechange", this.onRate);
    this.applyVolumes();
    this.seek(opts.at);
    this.timer = setInterval(this.check, CHECK_MS);
  }

  setVolumes(volumes: TrackVolumes) {
    this.opts.volumes = volumes;
    this.applyVolumes();
  }

  /**
   * The video was sent to `t`. Where the Tracks land there is a draw: WebKitGTK starts sound in steps of 42 ms, and
   * in the app about one landing in three was 80 ms early, as was one in two of the tries to put it right. So each
   * jump has all the tries, whatever was put right before.
   */
  seek(t: number) {
    this.fixes = [];
    this.move(t);
  }

  private move(t: number) {
    if (this.failed) return;
    this.settle();
    for (const { player } of this.tracks) player.seek(t);
  }

  destroy() {
    clearInterval(this.timer);
    for (const e of FOLLOWED) this.video.removeEventListener(e, this.follow);
    this.video.removeEventListener("pause", this.onPause);
    this.video.removeEventListener("seeking", this.onSeeking);
    this.video.removeEventListener("ratechange", this.onRate);
    for (const { el, player, stopVolume } of this.tracks) {
      stopVolume();
      el.removeEventListener("pause", this.onTrackPause);
      el.removeEventListener("play", this.onTrackPlay);
      el.pause();
      player.destroy();
    }
    setVolumeShare(this.video, 1);
  }

  private fail(message: string) {
    if (this.failed) return;
    this.failed = true;
    this.destroy();
    this.opts.onFailed(message);
  }

  private applyVolumes() {
    if (this.failed) return;
    const { volumes } = this.opts;
    for (const { key, el } of this.tracks) setVolumeShare(el, this.heard ? trackGain(volumes[key]) : 0);
    // While the Tracks load, a Track that was turned down isn't heard in the Mix either.
    setVolumeShare(this.video, this.heard || !isMix(volumes) ? 0 : 1);
  }

  private settle() {
    this.settledAt = performance.now() + SETTLE_MS;
    this.offs = [];
  }

  /** Whether the picture runs. */
  private get running() {
    const v = this.video;
    return !v.paused && !v.ended && !this.opts.main.seeking && (v.seeking || v.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA);
  }

  private onSeeking = () => {
    const t = this.video.currentTime;
    // Not where `seek` already sent them.
    if (this.tracks.some(({ el, player }) => !player.seeking && Math.abs(el.currentTime - t) > EARLY_S / 2)) this.move(t);
    this.follow();
  };

  private onRate = () => {
    this.giveRate();
    // One pipeline takes longer over a new speed than another, and it stays that way. Not at once: with a seek
    // right behind the new speed, WebKitGTK can leave a Track at the old one (see `check`).
    this.newRate = this.running;
  };

  private giveRate() {
    for (const { el } of this.tracks) {
      el.defaultPlaybackRate = this.video.playbackRate;
      el.playbackRate = this.video.playbackRate;
    }
    this.settle();
  }

  /** Sends the video and the Tracks to where the picture is. */
  private together() {
    const t = this.video.currentTime;
    this.newRate = false;
    this.opts.main.seek(t);
    this.move(t);
  }

  /** Something else than this paused a Track, as a media key does: the video pauses with it. */
  private onTrackPause = (e: Event) => {
    const track = this.tracks.find(({ el }) => el === e.currentTarget);
    if (track && this.heard && this.running && !track.player.seeking && !track.player.playing && !track.el.ended && this.covered(track)) {
      this.opts.main.pause();
    }
  };

  private onPause = () => {
    this.pausedAt = performance.now();
  };

  /**
   * And one that something else started starts the video. One that starts within [`PAUSE_HOLD_MS`] of the video's
   * pause was still told to play before; one later on was started by a media key.
   */
  private onTrackPlay = () => {
    const { main } = this.opts;
    if (this.heard && this.video.paused && !this.video.ended && !main.seeking && performance.now() - this.pausedAt > PAUSE_HOLD_MS) main.play();
  };

  /** Whether `track` has sound where the picture is; not in a gap, nor after its end. */
  private covered({ el }: Track) {
    const t = this.video.currentTime;
    return isBuffered(el.buffered, t, t + 0.001);
  }

  /** Plays and pauses the Tracks with the picture. */
  private follow = () => {
    if (this.failed) return;
    const { running } = this;
    for (const track of this.tracks) {
      const { el, player } = track;
      // Behind a gap in its sound it waits for the picture.
      const early = el.currentTime - this.video.currentTime > EARLY_S && !player.seeking && !this.covered(track);
      const play = running && !early;
      if (play === player.playing) continue;
      if (play) {
        player.play();
        this.settle();
      } else player.pause();
    }
  };

  private check = () => {
    if (this.failed) return;
    this.follow();
    if (this.opts.main.seeking || this.tracks.some(({ player }) => player.seeking)) return;
    if (!this.running) {
      if (this.video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) this.hear();
      return;
    }
    if (performance.now() < this.settledAt) return;
    // What is still off is put right while they are heard: better than no sound until then.
    this.hear();
    if (this.newRate) {
      if (this.tracks.some(({ el }) => el.playbackRate !== this.video.playbackRate)) this.giveRate();
      else this.together();
      return;
    }
    const t = this.video.currentTime;
    const offs = this.tracks.map((track) => (this.covered(track) && !track.el.paused ? (track.el.currentTime - t) / this.video.playbackRate : 0));
    const now = performance.now();
    this.fixes = this.fixes.filter((at) => now - at < FIX_PAUSE_MS);
    if (offs.some((off) => Math.abs(off) > WRONG_SPEED_S) && this.fixes.length < MAX_FIXES) {
      // The speed it says it has isn't given to it again; so another one, and with the next comparison the right one.
      this.tracks.forEach(({ el }, i) => {
        if (Math.abs(offs[i]) > WRONG_SPEED_S) el.playbackRate = this.video.playbackRate * 0.9;
      });
      this.newRate = true;
      this.fixes.push(now);
      this.settle();
      return;
    }
    this.offs = [...this.offs, offs].slice(-CHECKS);
    if (this.offs.length < CHECKS) return;
    const off = this.tracks.map((_, i) => middle(this.offs.map((o) => o[i])));
    if ((Math.max(...off) > EARLY_S || Math.min(...off) < -LATE_S) && this.fixes.length < MAX_FIXES) {
      this.fixes.push(now);
      this.together();
    }
  };

  /** From the Mix to the Tracks, once they are loaded and play. */
  private hear() {
    if (this.heard) return;
    this.heard = true;
    this.applyVolumes();
  }
}

const FOLLOWED = ["play", "playing", "pause", "waiting", "stalled", "seeked", "ended", "emptied", "canplay"] as const;

const middle = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
