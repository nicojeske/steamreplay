import { useMemo } from "react";
import { AudioLines, Crosshair, Maximize2, RotateCcw, ScanSearch, ZoomIn, ZoomOut } from "lucide-react";
import type { SessionDetail } from "../../bindings";
import { formatDuration } from "../../lib/format";
import { laneMarks } from "../../lib/exportMarks";
import { useShortcut } from "../../lib/shortcuts";
import { useExports } from "../../state/exports";
import { useExportedClips } from "../../state/exportedClips";
import { useHighlights } from "../../state/highlights";
import { useUi } from "../../state/ui";
import { useView, zoomBy, zoomFit, zoomToRange } from "../../state/view";
import { Button, IconButton } from "../ui/Button";
import { ProgressBar } from "../ui/misc";
import { ExportsLane } from "./ExportsLane";
import { HighlightsLane } from "./HighlightsLane";
import { LaughLane } from "./LaughLane";
import { LoudnessLane } from "./LoudnessLane";
import { Timeline } from "./Timeline";
import type { Analysis } from "./useAnalysis";
import { useProto } from "./proto/state";
import { useData } from "./proto/shared";
import { VariantA } from "./proto/VariantA";
import { VariantB } from "./proto/VariantB";
import { VariantC } from "./proto/VariantC";
import { VariantD } from "./proto/VariantD";
import { SelectionControls } from "./Transport";
import { useLayout } from "../../proto/state";
import "./proto/proto.css";

const ZOOM_STEP = 1.6;

function zoomSelection() {
  const { inS, outS } = useView.getState();
  if (inS === null || outS === null) return false;
  zoomToRange(inS, outS);
}

/** The timeline with its toolbar; the analysis progress while the waveform is not ready. */
export function TimelinePanel({ detail, analysis }: { detail: SessionDetail; analysis: Analysis }) {
  const { status, tiles, params, spikes, detector } = analysis;
  const follow = useView((s) => s.follow);
  const hasSelection = useView((s) => s.inS !== null);
  const span = useView((s) => s.viewEndS - s.viewStartS);
  const lane = useUi((s) => s.loudnessLane);
  const id = detail.summary.id;
  const hasMarks = useHighlights((s) => s.id === id && s.state.kind === "ready" && s.state.listing.records.some((r) => r.status !== "ignored"));
  const clips = useExportedClips((s) => (s.id === id ? s.clips : null));
  const jobs = useExports((s) => s.jobs);
  const exportMarks = useMemo(() => laneMarks(id, clips ?? [], jobs), [id, clips, jobs]);
  const segS = detail.mpd?.segmentDurationS ?? 3;
  const ready = status.kind === "ready" && tiles !== null && params !== null;

  // PROTOTYPE (#140): three variants of the timeline, switchable via `?variant=` and the yellow bar.
  const variant = useProto((s) => s.variant);
  const selectionHere = useLayout((s) => s.layout === "A" || s.layout === "D");
  const protoData = useData(detail, analysis);

  useShortcut("zoomIn", () => zoomBy(1 / ZOOM_STEP));
  useShortcut("zoomOut", () => zoomBy(ZOOM_STEP));
  useShortcut("zoomFit", zoomFit);
  useShortcut("zoomSelection", zoomSelection);
  useShortcut("follow", () => useView.getState().setFollow(!useView.getState().follow));

  return (
    <section className="timeline-panel" aria-label="Timeline">
      <div className="timeline-toolbar">
        <IconButton label="Zoom out" shortcut="zoomOut" size="sm" icon={<ZoomOut size={16} />} onClick={() => zoomBy(ZOOM_STEP)} />
        <IconButton label="Zoom in" shortcut="zoomIn" size="sm" icon={<ZoomIn size={16} />} onClick={() => zoomBy(1 / ZOOM_STEP)} />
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
              ? "Laughter lane: laughter probability, with the threshold line"
              : "Loudness lane: loudness above the baseline, with the threshold line"
          }
          size="sm"
          icon={<AudioLines size={16} />}
          active={lane}
          disabled={!ready}
          onClick={() => useUi.getState().set({ loudnessLane: !lane })}
        />
        {selectionHere && <><span className="toolbar-sep" /><SelectionControls ready size="sm" /></>}
        <span className="toolbar-text faint num">{span > 0 && `${formatDuration(span)} visible`}</span>
        <span className="spacer" />
        <span className="toolbar-text faint hide-narrow">Drag to pan · wheel to zoom · Shift+drag to select</span>
      </div>

      {protoData && (variant === "D" || variant === "E") ? (
        <VariantD data={protoData} stack={variant === "E"} />
      ) : protoData && variant === "A" ? (
        <VariantA data={protoData} />
      ) : protoData && variant === "B" ? (
        <VariantB data={protoData} />
      ) : protoData && variant === "C" ? (
        <VariantC data={protoData} />
      ) : ready ? (
        <div className="timeline-body">
          <Timeline id={detail.summary.id} tiles={tiles} spikes={spikes} markers={detail.markers} gaps={status.meta.gaps} segS={segS} />
          {hasMarks && <HighlightsLane sessionId={id} />}
          {exportMarks.length > 0 && <ExportsLane marks={exportMarks} sessionId={id} gameName={detail.summary.gameName} />}
          {lane &&
            (detector === "laughter" ? (
              <LaughLane sessionId={detail.summary.id} threshold={params.laughThreshold} />
            ) : (
              <LoudnessLane tiles={tiles} thresholdDb={params.thresholdDb} spikes={spikes} />
            ))}
        </div>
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
    </section>
  );
}
