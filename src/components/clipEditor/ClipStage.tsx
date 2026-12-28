import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Pause, Play, Repeat } from "lucide-react";
import { createDecodeWatch } from "../../lib/decodeWatch";
import { formatTimecode } from "../../lib/format";
import { IconButton } from "../ui/Button";
import { Tip } from "../ui/Tooltip";
import { Volume } from "../ui/Volume";
import { playFirstAudio } from "./firstAudio";
import { bindClipVideo, cycleRate, startClip, toggleClip, useClipPlayback, videoAt, videoSeeked } from "./playback";
import { videoAreaRef } from "../../state/videoArea";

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
  /** Switches the loop on or off. */
  onToggleLoop: () => void;
  /** Why the clip has no loop. */
  noLoop?: string;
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
export function ClipStage({ src, startAt = 0, autoPlay = false, onUnplayable, onToggleLoop, noLoop }: Props) {
  const [el, setEl] = useState<HTMLVideoElement | null>(null);
  const loopPicture = useRef<HTMLCanvasElement>(null);
  const t = useClipPlayback((s) => s.t);
  const playing = useClipPlayback((s) => s.playing);
  const duration = useClipPlayback((s) => s.duration);
  const rate = useClipPlayback((s) => s.rate);
  const loop = useClipPlayback((s) => s.loop);

  useEffect(() => {
    if (!el) return;
    bindClipVideo(el, loopPicture.current);
    let frame = 0;
    let reported = false;
    const unplayable = (kind: Unplayable["kind"], reason: string) => {
      if (reported) return;
      reported = true;
      onUnplayable({ kind, reason });
    };
    const watch = createDecodeWatch();
    const mark = () => {
      const frames = decodedFrames(el);
      if (frames !== null) watch.start(el.currentTime, frames);
    };
    const tick = () => {
      videoAt({ t: el.currentTime });
      const frames = decodedFrames(el);
      const problem = frames === null ? null : watch.check(el.currentTime, frames, el.playbackRate);
      if (problem) unplayable(problem.kind, problem.reason);
      if (!el.paused) frame = requestAnimationFrame(tick);
    };
    const onPlay = () => {
      videoAt({ t: el.currentTime, playing: true });
      mark();
      tick();
    };
    const onPause = () => {
      cancelAnimationFrame(frame);
      videoAt({ t: el.currentTime, playing: false });
    };
    const onSeeking = () => watch.pause();
    const onSeeked = () => {
      videoSeeked(el.currentTime);
      if (!el.paused) mark();
    };
    const onMeta = () => {
      playFirstAudio(el);
      useClipPlayback.setState({ duration: Number.isFinite(el.duration) ? el.duration : 0 });
      if (startAt > 0) el.currentTime = startAt;
      if (autoPlay) startClip();
    };
    const onData = () => {
      if (el.videoWidth === 0) unplayable("decode", "no video track decoded");
    };
    const onError = () => unplayable("load", el.error?.message || `media error ${el.error?.code ?? "?"}`);
    const onRateChange = () => !el.paused && mark();
    el.addEventListener("ratechange", onRateChange);
    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onPause);
    el.addEventListener("seeking", onSeeking);
    el.addEventListener("seeked", onSeeked);
    el.addEventListener("loadedmetadata", onMeta);
    el.addEventListener("loadeddata", onData);
    el.addEventListener("error", onError);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("ratechange", onRateChange);
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("seeking", onSeeking);
      el.removeEventListener("seeked", onSeeked);
      el.removeEventListener("loadedmetadata", onMeta);
      el.removeEventListener("loadeddata", onData);
      el.removeEventListener("error", onError);
      bindClipVideo(null);
    };
  }, [el, startAt, autoPlay, onUnplayable]);

  // After the listeners above, so that they are gone when the video is emptied. A video element
  // that leaves the page keeps its GStreamer pipeline and decoder until it is emptied: going
  // back and forth between a clip and its recording piled them up.
  useLayoutEffect(() => {
    if (!el) return;
    el.setAttribute("src", src);
    return () => {
      el.removeAttribute("src");
      el.load();
    };
  }, [el, src]);

  return (
    <div className="player">
      <div className="video-frame" ref={videoAreaRef}>
        <video ref={setEl} preload={preloadFor(src)} playsInline onClick={toggleClip} />
        <canvas ref={loopPicture} className="loop-picture" hidden />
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
          <span className="timecode num">
            {formatTimecode(t, 2)} <span className="faint">/ {formatTimecode(duration)}</span>
          </span>
          <Tip label="Playback speed">
            <button type="button" className="rate-pill num" aria-label="Playback speed" onMouseDown={(e) => e.preventDefault()} onClick={cycleRate}>
              {rate}×
            </button>
          </Tip>
          <IconButton label="Loop the selected words" shortcut="clipLoop" unavailable={noLoop} icon={<Repeat size={16} />} active={loop} onClick={onToggleLoop} />
          <Volume shortcut="clipMute" />
        </div>
      </div>
    </div>
  );
}
