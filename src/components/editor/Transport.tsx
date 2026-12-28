import { ChevronLeft, ChevronRight, FastForward, Pause, Play, Rewind } from "lucide-react";
import { formatTimecode } from "../../lib/format";
import { useView } from "../../state/view";
import { IconButton } from "../ui/Button";
import { Tip } from "../ui/Tooltip";
import { Volume } from "../ui/Volume";
import { TrackSliders } from "./TrackSliders";

type Props = {
  ready: boolean;
  playing: boolean;
  rateLabel: string;
  onTogglePlay: () => void;
  onJump: (dt: number) => void;
  onFrame: (dir: 1 | -1) => void;
  onRate: () => void;
};

/** Play controls and timecode under the video. The selection has its controls in the timeline's toolbar. */
export function Transport({ ready, playing, rateLabel, onTogglePlay, onJump, onFrame, onRate }: Props) {
  const playhead = useView((s) => s.playheadS);
  const duration = useView((s) => s.durationS);

  return (
    <div className="transport">
      <IconButton label="Previous frame" shortcut="prevFrame" icon={<ChevronLeft size={18} />} disabled={!ready} onClick={() => onFrame(-1)} />
      <IconButton label="Back 5 s" shortcut="back5" icon={<Rewind size={17} />} disabled={!ready} onClick={() => onJump(-5)} />
      <IconButton
        label={playing ? "Pause" : "Play"}
        shortcut="playPause"
        variant="primary"
        size="lg"
        className="play-button"
        icon={playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
        disabled={!ready}
        onClick={onTogglePlay}
      />
      <IconButton label="Forward 5 s" shortcut="forward5" icon={<FastForward size={17} />} disabled={!ready} onClick={() => onJump(5)} />
      <IconButton label="Next frame" shortcut="nextFrame" icon={<ChevronRight size={18} />} disabled={!ready} onClick={() => onFrame(1)} />
      <span className="timecode">
        <span className="num">{formatTimecode(playhead, 2)}</span>
        <span className="faint num"> / {formatTimecode(duration)}</span>
      </span>
      <Tip label="Playback speed" shortcut="playForward">
        <button type="button" className="rate-pill num" onMouseDown={(e) => e.preventDefault()} onClick={onRate} disabled={!ready}>
          {rateLabel}
        </button>
      </Tip>
      <Volume shortcut="mute" />
      <TrackSliders />
    </div>
  );
}
