import type { TrackChunks, TrackVolumes } from "../bindings";
import { followVolume, setVolumeShare } from "../state/volume";
import { MsePlayer, trackSource } from "./msePlayer";
import { isMix, trackGain, TRACKS, type TrackKey } from "./tracks";

/** A Track this far from the picture is moved back to it (s). Sound that comes 45 ms early starts to show. */
const OFF_S = 0.04;
/** How often the Tracks are compared with the picture (ms). */
const CHECK_MS = 200;
/** How long after a start, a seek or a new speed a Track's time says nothing yet (ms). */
const SETTLE_MS = 400;
/** Moved this many times in a row, a Track that is still a little off stays there: each move is a short gap in the sound. */
const MAX_MOVES = 4;
/** Further off than this it is moved however often it was (s). */
const FAR_OFF_S = 0.25;

type Track = { key: TrackKey; el: HTMLMediaElement; player: MsePlayer; stopVolume: () => void };

type Options = {
  id: string;
  chunks: TrackChunks;
  volumes: TrackVolumes;
  /** Where the video is, or is on its way to (s). */
  at: number;
  /** The player of the video. */
  main: { readonly seeking: boolean; pause: () => void };
  /** The Tracks can't be played; the video has its own sound again. */
  onFailed: (message: string) => void;
};

/**
 * Plays Nightcap's four Tracks beside the video, each at its own volume, in place of the video's own
 * sound, the Mix: that one goes silent as soon as the Tracks play in time with the picture.
 *
 * Each Track is an audio element with the Track's own chunks, and follows the video: it plays, pauses,
 * seeks and changes speed with it. Compared in the app with two other ways (#212): mixing the chunks
 * anew for each volume and swapping them in the video's SourceBuffer was heard 0.1 to 0.2 s late, with
 * a dropout at each step of a slider; decoding them into Web Audio ran 50 to 70 ms behind the picture and
 * by up to 160 ms off at other speeds. The elements change at once and without a gap, and run on
 * the clock of the video's own sound.
 */
export class TrackSound {
  private readonly tracks: Track[];
  private readonly timer: ReturnType<typeof setInterval>;
  /** The Tracks are heard, not the Mix. */
  private heard = false;
  private failed = false;
  /** The Tracks' times count again from here on (`performance.now()`). */
  private settledAt = 0;
  private moves = 0;
  /** How long a Track takes to play on after it was moved (s), learned from where it ends up. */
  private lag = 0.02;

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
      return { key, el, player, stopVolume: followVolume(() => el) };
    });
    for (const e of FOLLOWED) video.addEventListener(e, this.follow);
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

  /** The video was sent to `t`. */
  seek(t: number) {
    if (this.failed) return;
    this.settle();
    for (const { player } of this.tracks) player.seek(t);
  }

  destroy() {
    clearInterval(this.timer);
    for (const e of FOLLOWED) this.video.removeEventListener(e, this.follow);
    this.video.removeEventListener("seeking", this.onSeeking);
    this.video.removeEventListener("ratechange", this.onRate);
    for (const { el, player, stopVolume } of this.tracks) {
      stopVolume();
      el.removeEventListener("pause", this.onTrackPause);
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
    this.moves = 0;
  }

  /** Whether the picture runs. */
  private get running() {
    const v = this.video;
    return !v.paused && !v.ended && !this.opts.main.seeking && (v.seeking || v.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA);
  }

  private onSeeking = () => {
    const t = this.video.currentTime;
    // Not where `seek` already sent them.
    if (this.tracks.some(({ el, player }) => !player.seeking && Math.abs(el.currentTime - t) > OFF_S / 2)) this.seek(t);
    this.follow();
  };

  private onRate = () => {
    for (const { el } of this.tracks) {
      el.defaultPlaybackRate = this.video.playbackRate;
      el.playbackRate = this.video.playbackRate;
    }
    this.settle();
  };

  /** Something else than this paused a Track, as a media key does: the video pauses with it. */
  private onTrackPause = (e: Event) => {
    const track = this.tracks.find(({ el }) => el === e.currentTarget);
    if (track && this.heard && this.running && !track.player.seeking && !track.player.playing && !track.el.ended && this.covered(track)) {
      this.opts.main.pause();
    }
  };

  /** Whether `track` has sound where the picture is; not in a gap, nor after its end. */
  private covered({ el }: Track) {
    const t = this.video.currentTime;
    for (let i = 0; i < el.buffered.length; i++) if (el.buffered.start(i) <= t + 0.05 && el.buffered.end(i) > t) return true;
    return false;
  }

  /** Plays and pauses the Tracks with the picture. */
  private follow = () => {
    if (this.failed) return;
    const { running } = this;
    for (const track of this.tracks) {
      const { el, player } = track;
      // Behind a gap in its sound it waits for the picture.
      const early = el.currentTime - this.video.currentTime > OFF_S && !player.seeking && !this.covered(track);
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
    const t = this.video.currentTime;
    const offs = this.tracks.filter((track) => this.covered(track) && !track.el.paused).map(({ el }) => el.currentTime - t);
    const off = offs.reduce((most, o) => (Math.abs(o) > Math.abs(most) ? o : most), 0);
    if (Math.abs(off) <= OFF_S) this.moves = 0;
    else if (this.moves < MAX_MOVES || Math.abs(off) > FAR_OFF_S) {
      const rate = this.video.playbackRate;
      // Where the last move ended up tells how long one takes.
      if (this.moves > 0) this.lag = Math.min(0.5, Math.max(0, this.lag - off / rate));
      const moves = this.moves + 1;
      this.seek(t + this.lag * rate);
      this.moves = moves;
      return;
    }
    this.hear();
  };

  /** From the Mix to the Tracks, once they are loaded and in time. */
  private hear() {
    if (this.heard) return;
    this.heard = true;
    this.applyVolumes();
  }
}

const FOLLOWED = ["play", "playing", "pause", "waiting", "stalled", "seeked", "ended", "emptied", "canplay"] as const;
