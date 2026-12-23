import { useEffect, useState } from "react";
import { Pause, Play } from "lucide-react";
import { formatTimecode } from "../../lib/format";
import { IconButton } from "../ui/Button";
import { Tip } from "../ui/Tooltip";
import { Volume } from "../ui/Volume";
import { laneSeek } from "./laneView";
import { bindClipVideo, cycleRate, toggleClip, useClipPlayback } from "./playback";
import { videoAreaRef } from "../../state/videoArea";

/** Playing this long without a single decoded frame means the webview shows no picture. */
const NO_FRAMES_S = 1.5;
/** Over this much playback, fewer decoded frames per second than `MIN_FPS` means a stutter. */
const SLOW_WINDOW_S = 3;
const MIN_FPS = 20;

/**
 * Why the video cannot be watched:
 * - `load`: the element could not load or decode the file at all (a media error). The AppImage's
 *   WebKit cannot load `replay://` URLs into a video element; WebView2 refuses some codecs.
 * - `decode`: it plays without a picture (Windows without HEVC support plays only the sound).
 * - `slow`: frames decode too slowly to watch (software HEVC in the AppImage).
 */
export type Unplayable = { kind: "load" | "decode" | "slow"; reason: string };

type Props = {
  src: string;
  /** Where to start, and whether to play right away (when another source takes over). */
  startAt?: number;
  autoPlay?: boolean;
  onUnplayable: (why: Unplayable) => void;
};

/**
 * How much of `src` the video element may load ahead. For a `blob:` URL with `preload="auto"`,
 * WebKitGTK 2.50 (the AppImage's) puts a 2 MB ring buffer in front of the demuxer, and GStreamer's
 * `queue2` then hands out wrong bytes for clips of high bitrate: the picture turns into green and
 * pink blocks. Any other value leaves the ring buffer out; a blob is in memory already.
 */
const preloadFor = (src: string) => (src.startsWith("blob:") ? "metadata" : "auto");

const decodedFrames = (el: HTMLVideoElement): number | null => el.getVideoPlaybackQuality?.().totalVideoFrames ?? null;

/** The clip's video with a small transport; feeds `useClipPlayback`. */
export function ClipStage({ src, startAt = 0, autoPlay = false, onUnplayable }: Props) {
  const [el, setEl] = useState<HTMLVideoElement | null>(null);
  const t = useClipPlayback((s) => s.t);
  const playing = useClipPlayback((s) => s.playing);
  const duration = useClipPlayback((s) => s.duration);
  const rate = useClipPlayback((s) => s.rate);

  useEffect(() => {
    if (!el) return;
    bindClipVideo(el);
    let frame = 0;
    let reported = false;
    const unplayable = (kind: Unplayable["kind"], reason: string) => {
      if (reported) return;
      reported = true;
      onUnplayable({ kind, reason });
    };
    // Time and decoded frames when playback last started or jumped.
    let since: { t: number; frames: number } | null = null;
    const mark = () => {
      const frames = decodedFrames(el);
      since = frames === null ? null : { t: el.currentTime, frames };
    };
    const tick = () => {
      useClipPlayback.setState({ t: el.currentTime });
      const frames = decodedFrames(el);
      if (since && frames !== null) {
        const played = el.currentTime - since.t;
        const fps = (frames - since.frames) / played;
        if (played > NO_FRAMES_S && frames === since.frames) unplayable("decode", "no video frames decoded");
        // Sped up, a player drops frames that it would show at 1×.
        else if (el.playbackRate <= 1 && played > SLOW_WINDOW_S && fps < MIN_FPS) unplayable("slow", `${fps.toFixed(0)} frames per second`);
      }
      if (!el.paused) frame = requestAnimationFrame(tick);
    };
    const onPlay = () => {
      useClipPlayback.setState({ playing: true });
      mark();
      tick();
    };
    const onPause = () => {
      cancelAnimationFrame(frame);
      useClipPlayback.setState({ playing: false, t: el.currentTime });
    };
    const onSeeked = () => {
      useClipPlayback.setState({ t: el.currentTime });
      laneSeek(el.currentTime);
      if (!el.paused) mark();
    };
    const onMeta = () => {
      useClipPlayback.setState({ duration: Number.isFinite(el.duration) ? el.duration : 0 });
      if (startAt > 0) el.currentTime = startAt;
      if (autoPlay) void el.play().catch(() => {});
    };
    const onData = () => {
      if (el.videoWidth === 0) unplayable("decode", "no video track decoded");
    };
    const onError = () => unplayable("load", el.error?.message || `media error ${el.error?.code ?? "?"}`);
    const onRateChange = () => !el.paused && mark();
    el.addEventListener("ratechange", onRateChange);
    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onPause);
    el.addEventListener("seeked", onSeeked);
    el.addEventListener("loadedmetadata", onMeta);
    el.addEventListener("loadeddata", onData);
    el.addEventListener("error", onError);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("ratechange", onRateChange);
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("seeked", onSeeked);
      el.removeEventListener("loadedmetadata", onMeta);
      el.removeEventListener("loadeddata", onData);
      el.removeEventListener("error", onError);
      bindClipVideo(null);
    };
  }, [el, startAt, autoPlay, onUnplayable]);

  return (
    <div className="player">
      <div className="video-frame" ref={videoAreaRef}>
        <video ref={setEl} preload={preloadFor(src)} src={src} playsInline onClick={toggleClip} />
      </div>
      <div className="transport">
        <div className="transport-group">
          <IconButton
            label={playing ? "Pause" : "Play"}
            shortcut="clipPlayPause"
            variant="primary"
            className="play-button"
            icon={playing ? <Pause size={16} /> : <Play size={16} />}
            onClick={toggleClip}
          />
          <span className="timecode mono">
            {formatTimecode(t, 2)} <span className="faint">/ {formatTimecode(duration)}</span>
          </span>
          <Tip label="Playback speed">
            <button type="button" className="rate-pill mono" aria-label="Playback speed" onMouseDown={(e) => e.preventDefault()} onClick={cycleRate}>
              {rate}×
            </button>
          </Tip>
          <Volume shortcut="clipMute" />
        </div>
      </div>
    </div>
  );
}
