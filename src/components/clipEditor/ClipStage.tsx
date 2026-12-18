import { useEffect, useState } from "react";
import { Pause, Play } from "lucide-react";
import { formatTimecode } from "../../lib/format";
import { IconButton } from "../ui/Button";
import { bindClipVideo, toggleClip, useClipPlayback } from "./playback";

/** The clip's video with a small transport; feeds `useClipPlayback`. */
export function ClipStage({ src }: { src: string }) {
  const [el, setEl] = useState<HTMLVideoElement | null>(null);
  const t = useClipPlayback((s) => s.t);
  const playing = useClipPlayback((s) => s.playing);
  const duration = useClipPlayback((s) => s.duration);

  useEffect(() => {
    if (!el) return;
    bindClipVideo(el);
    let frame = 0;
    const tick = () => {
      useClipPlayback.setState({ t: el.currentTime });
      if (!el.paused) frame = requestAnimationFrame(tick);
    };
    const onPlay = () => {
      useClipPlayback.setState({ playing: true });
      tick();
    };
    const onPause = () => {
      cancelAnimationFrame(frame);
      useClipPlayback.setState({ playing: false, t: el.currentTime });
    };
    const onSeeked = () => useClipPlayback.setState({ t: el.currentTime });
    const onMeta = () => useClipPlayback.setState({ duration: Number.isFinite(el.duration) ? el.duration : 0 });
    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onPause);
    el.addEventListener("seeked", onSeeked);
    el.addEventListener("loadedmetadata", onMeta);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("seeked", onSeeked);
      el.removeEventListener("loadedmetadata", onMeta);
      bindClipVideo(null);
    };
  }, [el]);

  return (
    <div className="player">
      <div className="video-frame">
        <video ref={setEl} src={src} preload="auto" playsInline onClick={toggleClip} />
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
        </div>
      </div>
    </div>
  );
}
