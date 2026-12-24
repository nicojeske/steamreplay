import { useMemo } from "react";
import { AudioLines, CircleAlert, Crosshair, Maximize2, RotateCcw, ScanSearch, ZoomIn, ZoomOut } from "lucide-react";
import type { SessionDetail } from "../../bindings";
import { formatDuration } from "../../lib/format";
import { laneMarks } from "../../lib/exportMarks";
import { useShortcut } from "../../lib/shortcuts";
import { useClippedMoments } from "../../state/clippedMoments";
import { useExports } from "../../state/exports";
import { useExportedClips } from "../../state/exportedClips";
import { useUi } from "../../state/ui";
import { useView, zoomBy, zoomFit, zoomToRange } from "../../state/view";
import { Button, IconButton } from "../ui/Button";
import { ProgressBar } from "../ui/misc";
import { SelectionControls } from "./SelectionControls";
import { Timeline } from "./Timeline";
import type { Analysis } from "./useAnalysis";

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

/** The timeline with its toolbar; the analysis progress while the waveform is not ready. */
export function TimelinePanel({ detail, analysis }: { detail: SessionDetail; analysis: Analysis }) {
  const { status, tiles, params, spikes, detector, laugh } = analysis;
  const follow = useView((s) => s.follow);
  const hasSelection = useView((s) => s.inS !== null);
  const span = useView((s) => s.viewEndS - s.viewStartS);
  const lane = useUi((s) => s.loudnessLane);
  const id = detail.summary.id;
  const clips = useExportedClips((s) => (s.id === id ? s.clips : null));
  const jobs = useExports((s) => s.jobs);
  const exportMarks = useMemo(() => laneMarks(id, clips ?? [], jobs), [id, clips, jobs]);
  const clipped = useClippedMoments(id, spikes);
  const segS = detail.mpd?.segmentDurationS ?? 3;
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
        <span className="toolbar-sep" />
        <SelectionControls />
        <span className="toolbar-text toolbar-span faint num">{span > 0 && `${formatDuration(span)} visible`}</span>
        <span className="spacer" />
        <span className="toolbar-text faint hide-narrow">Drag to pan · wheel to zoom · Shift+drag to select</span>
      </div>

      {ready ? (
        <Timeline
          id={id}
          gameName={detail.summary.gameName}
          tiles={tiles}
          spikes={spikes}
          clipped={clipped}
          laughs={detector === "laughter"}
          finding={laugh.kind === "idle" || laugh.kind === "running"}
          exports={exportMarks}
          markers={detail.markers}
          gaps={status.meta.gaps}
          segS={segS}
          curve={lane ? params : null}
        />
      ) : (
        <div className="timeline-status">
          {status.kind === "running" ? (
            <>
              <AudioLines size={20} className="faint" aria-hidden />
              <span>Analysing audio…</span>
              <ProgressBar value={status.fraction} label="Analysis progress" />
              <Button size="sm" variant="ghost" onClick={analysis.cancel}>
                Cancel
              </Button>
            </>
          ) : (
            <>
              {status.kind === "failed" && <CircleAlert size={16} className="danger" aria-hidden />}
              <span className={status.kind === "failed" ? "danger" : "muted"}>
                {status.kind === "failed" ? `Analysis failed: ${status.message}` : "Analysis cancelled."}
              </span>
              <Button size="sm" icon={<RotateCcw size={14} />} onClick={analysis.retry}>
                Analyse again
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
