import { Crosshair, Maximize2, ZoomIn, ZoomOut } from "lucide-react";
import { useShortcut } from "../../lib/shortcuts";
import { IconButton } from "../ui/Button";
import { fitLane, setLaneFollow, useClipLaneView, zoomLaneBy } from "./laneView";
import { useClipPlayback } from "./playback";

/** One zoom step of the buttons and keys, as on the recording timeline. */
const ZOOM_STEP = 1.6;

const zoom = (factor: number) => zoomLaneBy(factor, useClipPlayback.getState().t);
const toggleFollow = () => setLaneFollow(!useClipLaneView.getState().follow);

/** The Speaker tracks' zoom and Follow buttons, with the recording timeline's keys. */
export function LaneViewButtons() {
  const follow = useClipLaneView((s) => s.follow);
  // The recording timeline is not mounted while the clip editor is, so the keys are free.
  useShortcut("zoomIn", () => zoom(1 / ZOOM_STEP));
  useShortcut("zoomOut", () => zoom(ZOOM_STEP));
  useShortcut("zoomFit", fitLane);
  useShortcut("clipFollow", toggleFollow);
  return (
    <>
      <IconButton label="Zoom out" shortcut="zoomOut" size="sm" icon={<ZoomOut size={16} />} onClick={() => zoom(ZOOM_STEP)} />
      <IconButton label="Zoom in" shortcut="zoomIn" size="sm" icon={<ZoomIn size={16} />} onClick={() => zoom(1 / ZOOM_STEP)} />
      <IconButton label="Show the whole Clip" shortcut="zoomFit" size="sm" icon={<Maximize2 size={15} />} onClick={fitLane} />
      <IconButton label="Follow the playhead" shortcut="clipFollow" size="sm" icon={<Crosshair size={16} />} active={follow} onClick={toggleFollow} />
      <span className="toolbar-sep" />
    </>
  );
}
