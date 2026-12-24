import { ArrowLeftToLine, ArrowRightToLine, Repeat, Scissors, SquarePlay, X } from "lucide-react";
import { joinedLength } from "../../lib/cuts";
import { formatTimecode } from "../../lib/format";
import { useShortcut } from "../../lib/shortcuts";
import { outerBounds } from "../../lib/suggestions";
import { cutAtPlayhead, playSelection, redoSegments, undoSegments, useSelectionSegments } from "../../state/cutting";
import { useView } from "../../state/view";
import { IconButton } from "../ui/Button";

const setIn = () => useView.getState().setIn(useView.getState().playheadS);
const setOut = () => useView.getState().setOut(useView.getState().playheadS);
const toggleLoop = () => useView.getState().setLoop(!useView.getState().loop);

/** The in/out selection in the timeline's toolbar: its ends, cut, loop, play and clear. Owns their keys. */
export function SelectionControls() {
  const inS = useView((s) => s.inS);
  const outS = useView((s) => s.outS);
  const loop = useView((s) => s.loop);
  const cutting = useView((s) => s.cutFromS !== null);
  const segments = useSelectionSegments();
  const hasSelection = inS !== null && outS !== null;
  // The outer range of what is exported, as the Export form's selection row reads; an empty selection (a Shift+click) as it is.
  const shown = hasSelection ? outerBounds({ segments: segments ?? [{ startS: inS, endS: outS }] }) : null;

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
    <div className="selection-controls" role="group" aria-label="Selection">
      <IconButton label="Set in point" shortcut="setIn" size="sm" icon={<ArrowRightToLine size={16} />} onClick={setIn} />
      <div className={`selection-readout ${hasSelection ? "" : "empty"}`}>
        {shown ? (
          <>
            <span className="num">{formatTimecode(shown.startS, 1)}</span>
            <span className="muted">→</span>
            <span className="num">{formatTimecode(shown.endS, 1)}</span>
            <span className="selection-length num">{joinedLength(segments ?? []).toFixed(1)} s</span>
          </>
        ) : (
          <span className="faint">No selection</span>
        )}
      </div>
      <IconButton label="Set out point" shortcut="setOut" size="sm" icon={<ArrowLeftToLine size={16} />} onClick={setOut} />
      <IconButton
        label={cutting ? "Cut out from the mark to here" : "Cut a part out: mark where it starts"}
        shortcut="cut"
        size="sm"
        icon={<Scissors size={15} />}
        active={cutting}
        onClick={cutAtPlayhead}
      />
      <IconButton label="Loop the selection" shortcut="loop" size="sm" icon={<Repeat size={15} />} active={loop} onClick={toggleLoop} />
      <IconButton label="Play the selection" size="sm" icon={<SquarePlay size={16} />} disabled={!hasSelection} onClick={playSelection} />
      <IconButton
        label="Clear the selection"
        shortcut="clearSelection"
        size="sm"
        icon={<X size={16} />}
        disabled={!hasSelection}
        onClick={() => useView.getState().clearSelection()}
      />
    </div>
  );
}
