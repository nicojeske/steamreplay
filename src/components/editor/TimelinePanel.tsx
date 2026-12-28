import { useMemo } from "react";
import { AudioLines, Crosshair, Maximize2, Rows4, ScanSearch, ZoomIn, ZoomOut } from "lucide-react";
import type { SessionDetail } from "../../bindings";
import { formatDuration } from "../../lib/format";
import { laneMarks } from "../../lib/exportMarks";
import { knownGaps } from "../../lib/gaps";
import { useShortcut } from "../../lib/shortcuts";
import { TRACKS } from "../../lib/tracks";
import { useClippedMoments } from "../../state/clippedMoments";
import { useExports } from "../../state/exports";
import { useExportedClips } from "../../state/exportedClips";
import { useUi, type TrackId } from "../../state/ui";
import { useView, zoomBy, zoomFit, zoomToRange } from "../../state/view";
import { IconButton } from "../ui/Button";
import { AnalysisStatus } from "./AnalysisStatus";
import { SelectionControls } from "./SelectionControls";
import { Timeline } from "./Timeline";
import type { Analysis } from "./useAnalysis";
import { useTrackWaves } from "./useTrackWaves";

const ZOOM_STEP = 1.6;

function zoomSelection() {
  const { inS, outS } = useView.getState();
  if (inS === null || outS === null) return false;
  zoomToRange(inS, outS);
}

/** Switches the track of Laughter or Loudness; on, it shows even if its eye had hidden it. */
function toggleCurve() {
  const { loudnessLane, hiddenTracks, set } = useUi.getState();
  set({ loudnessLane: !loudnessLane, hiddenTracks: hiddenTracks.filter((t) => t !== "curve") });
}

/** Switches the lanes of the Tracks. On, their eyes are as they were; had those hidden all four, all show. */
function toggleTrackLanes() {
  const { trackLanes, hiddenTracks, set } = useUi.getState();
  const lanes: readonly TrackId[] = TRACKS.map((t) => t.key);
  const allHidden = lanes.every((lane) => hiddenTracks.includes(lane));
  set({ trackLanes: !trackLanes, hiddenTracks: !trackLanes && allHidden ? hiddenTracks.filter((t) => !lanes.includes(t)) : hiddenTracks });
}

/** The timeline with its toolbar. Until the audio is analysed, only the waveform, the moments and the curve are missing. */
export function TimelinePanel({ detail, analysis }: { detail: SessionDetail; analysis: Analysis }) {
  const { status, tiles, params, spikes, detector, laugh } = analysis;
  const follow = useView((s) => s.follow);
  const hasSelection = useView((s) => s.inS !== null);
  const span = useView((s) => s.viewEndS - s.viewStartS);
  const lane = useUi((s) => s.loudnessLane);
  const lanesOn = useUi((s) => s.trackLanes);
  const id = detail.summary.id;
  const clips = useExportedClips((s) => (s.id === id ? s.clips : null));
  const exportsError = useExportedClips((s) => (s.id === id ? s.error : null));
  const jobs = useExports((s) => s.jobs);
  const exportMarks = useMemo(() => laneMarks(id, clips ?? [], jobs), [id, clips, jobs]);
  const clipped = useClippedMoments(id, spikes);
  const segS = detail.mpd?.segmentDurationS ?? 3;
  const chunkGaps = useMemo(() => knownGaps(detail.chunks, segS), [detail.chunks, segS]);
  // Switched off, no Track is read, and what is being read stops.
  const trackWaves = useTrackWaves(detail, lanesOn && status.kind === "ready" ? status.meta : null);
  const ready = status.kind === "ready" && tiles !== null && params !== null;

  useShortcut("zoomIn", () => zoomBy(1 / ZOOM_STEP));
  useShortcut("zoomOut", () => zoomBy(ZOOM_STEP));
  useShortcut("zoomFit", zoomFit);
  useShortcut("zoomSelection", zoomSelection);
  useShortcut("follow", () => useView.getState().setFollow(!useView.getState().follow));

  return (
    <div className="timeline-panel">
      <div className="timeline-toolbar">
        <IconButton label="Zoom out" shortcut="zoomOut" size="sm" className="toolbar-zoom" icon={<ZoomOut size={16} />} onClick={() => zoomBy(ZOOM_STEP)} />
        <IconButton label="Zoom in" shortcut="zoomIn" size="sm" className="toolbar-zoom" icon={<ZoomIn size={16} />} onClick={() => zoomBy(1 / ZOOM_STEP)} />
        <IconButton label="Show the whole recording" shortcut="zoomFit" size="sm" icon={<Maximize2 size={15} />} onClick={zoomFit} />
        <IconButton
          label="Zoom to the selection"
          shortcut="zoomSelection"
          size="sm"
          icon={<ScanSearch size={16} />}
          disabled={!hasSelection}
          onClick={zoomSelection}
        />
        <span className="toolbar-sep" />
        <IconButton
          label="Follow the playhead"
          shortcut="follow"
          size="sm"
          icon={<Crosshair size={16} />}
          active={follow}
          onClick={() => useView.getState().setFollow(!follow)}
        />
        <IconButton
          label={
            detector === "laughter"
              ? "Laughter track: laughter probability, with the threshold line"
              : "Loudness track: loudness above the baseline, with the threshold line"
          }
          size="sm"
          icon={<AudioLines size={16} />}
          active={lane}
          disabled={!ready}
          onClick={toggleCurve}
        />
        {detail.separateTracks && (
          <IconButton
            label="Track lanes: Game, Mic, Voice and Other, each with its own waveform"
            size="sm"
            icon={<Rows4 size={16} />}
            active={lanesOn}
            onClick={toggleTrackLanes}
          />
        )}
        <span className="toolbar-sep" />
        <SelectionControls />
        <span className="toolbar-text toolbar-span faint num">{span > 0 && `${formatDuration(span)} visible`}</span>
        <span className="spacer" />
        <span className="toolbar-text faint hide-narrow">Drag to pan · wheel to zoom · Shift+drag to select</span>
      </div>

      <Timeline
        id={id}
        gameName={detail.summary.gameName}
        tiles={tiles}
        analysisStatus={<AnalysisStatus analysis={analysis} />}
        spikes={spikes}
        clipped={clipped}
        laughs={detector === "laughter"}
        finding={laugh.kind === "idle" || laugh.kind === "running"}
        trackWaves={lanesOn ? trackWaves : null}
        noMix={status.kind === "failed" || status.kind === "cancelled"}
        exports={exportMarks}
        exportsError={exportsError}
        onRetryExports={() => void useExportedClips.getState().load(id)}
        markers={detail.markers}
        gaps={status.kind === "ready" ? status.meta.gaps : chunkGaps}
        chunks={detail.chunks}
        segS={segS}
        curve={lane && ready ? params : null}
      />
    </div>
  );
}
