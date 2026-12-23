import {
  ArrowLeftToLine,
  ArrowRightToLine,
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  Repeat,
  Rewind,
  Scissors,
  FastForward,
  SquarePlay,
  X,
} from "lucide-react";
import { joinedLength } from "../../lib/cuts";
import { outerBounds } from "../../lib/suggestions";
import { formatTimecode } from "../../lib/format";
import { useShortcut } from "../../lib/shortcuts";
import { cutAtPlayhead, playSelection, redoSegments, undoSegments, useSelectionSegments } from "../../state/cutting";
import { useView } from "../../state/view";
import { useLayout } from "../../proto/state";
import { IconButton } from "../ui/Button";
import { Tip } from "../ui/Tooltip";
import { Volume } from "../ui/Volume";

type Props = {
  ready: boolean;
  playing: boolean;
  rateLabel: string;
  onTogglePlay: () => void;
  onJump: (dt: number) => void;
  onFrame: (dir: 1 | -1) => void;
  onRate: () => void;
};

/** Play controls, timecode, and the in/out selection under the video. Owns the selection keys. */
export function Transport({ ready, playing, rateLabel, onTogglePlay, onJump, onFrame, onRate }: Props) {
  const playhead = useView((s) => s.playheadS);
  const duration = useView((s) => s.durationS);
  const layout = useLayout((s) => s.layout);

  return (
    <div className="transport">
      <div className="transport-group">
        <IconButton label="Previous frame" shortcut="prevFrame" icon={<ChevronLeft size={18} />} disabled={!ready} onClick={() => onFrame(-1)} />
        <IconButton label="Back 5 s" shortcut="back5" icon={<Rewind size={17} />} disabled={!ready} onClick={() => onJump(-5)} />
        <IconButton
          label={playing ? "Pause" : "Play"}
          shortcut="playPause"
          variant="primary"
          size="lg"
          className="play-button"
          icon={playing ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
          disabled={!ready}
          onClick={onTogglePlay}
        />
        <IconButton label="Forward 5 s" shortcut="forward5" icon={<FastForward size={17} />} disabled={!ready} onClick={() => onJump(5)} />
        <IconButton label="Next frame" shortcut="nextFrame" icon={<ChevronRight size={18} />} disabled={!ready} onClick={() => onFrame(1)} />
        <span className="timecode">
          <span className="mono">{formatTimecode(playhead, 2)}</span>
          <span className="faint mono"> / {formatTimecode(duration)}</span>
        </span>
        <Tip label="Playback speed" shortcut="playForward">
          <button type="button" className="rate-pill mono" onMouseDown={(e) => e.preventDefault()} onClick={onRate} disabled={!ready}>
            {rateLabel}
          </button>
        </Tip>
        <Volume shortcut="mute" />
      </div>

      {layout !== "A" && layout !== "D" && <SelectionControls ready={ready} />}
    </div>
  );
}

/** The in/out selection with its keys; A keeps it in the timeline's toolbar. */
export function SelectionControls({ ready, size = "md" }: { ready: boolean; size?: "sm" | "md" }) {
  const inS = useView((s) => s.inS);
  const outS = useView((s) => s.outS);
  const loop = useView((s) => s.loop);
  const cutting = useView((s) => s.cutFromS !== null);
  const segments = useSelectionSegments();
  const hasSelection = inS !== null && outS !== null;
  // The outer range of what is exported, as the Export card reads; an empty selection (a Shift+click) as it is.
  const shown = hasSelection ? outerBounds({ segments: segments ?? [{ startS: inS, endS: outS }] }) : null;

  const setIn = () => useView.getState().setIn(useView.getState().playheadS);
  const setOut = () => useView.getState().setOut(useView.getState().playheadS);
  const toggleLoop = () => useView.getState().setLoop(!useView.getState().loop);
  useShortcut("setIn", setIn);
  useShortcut("setOut", setOut);
  // A held key would mark both ends at once.
  useShortcut("cut", (e) => e.repeat || cutAtPlayhead());
  useShortcut("undoCut", undoSegments);
  useShortcut("redoCut", redoSegments);
  useShortcut("loop", toggleLoop);
  useShortcut("clearSelection", () => {
    if (useView.getState().cutFromS !== null) {
      useView.getState().setCutFrom(null);
      return;
    }
    if (useView.getState().inS === null) return false;
    useView.getState().clearSelection();
  });

  return (
    <div className="transport-group selection-group">
      <IconButton size={size} label="Set in point" shortcut="setIn" icon={<ArrowRightToLine size={17} />} onClick={setIn} />
      <div className={`selection-readout ${hasSelection ? "" : "empty"}`}>
        {shown ? (
          <>
            <span className="mono">{formatTimecode(shown.startS, 1)}</span>
            <span className="faint">→</span>
            <span className="mono">{formatTimecode(shown.endS, 1)}</span>
            <span className="selection-length num">{joinedLength(segments ?? []).toFixed(1)} s</span>
          </>
        ) : (
          <span className="faint">No selection</span>
        )}
      </div>
      <IconButton size={size} label="Set out point" shortcut="setOut" icon={<ArrowLeftToLine size={17} />} onClick={setOut} />
      <IconButton
        label={cutting ? "Cut out from the mark to here" : "Cut a part out: mark where it starts"}
        shortcut="cut"
        icon={<Scissors size={16} />}
        active={cutting}
        onClick={cutAtPlayhead}
      />
      <IconButton size={size} label="Loop the selection" shortcut="loop" icon={<Repeat size={16} />} active={loop} onClick={toggleLoop} />
      <IconButton size={size} label="Play the selection" icon={<SquarePlay size={17} />} disabled={!hasSelection || !ready} onClick={playSelection} />
      <IconButton
        label="Clear the selection"
        shortcut="clearSelection"
        icon={<X size={17} />}
        disabled={!hasSelection}
        onClick={() => useView.getState().clearSelection()}
      />
    </div>
  );
}
