import { useEffect, useMemo, useRef } from "react";
import { AudioWaveform, Brackets, Check, Flag, Laugh, Play, RotateCcw, TriangleAlert } from "lucide-react";
import type { Marker, SessionDetail, Spike } from "../../bindings";
import { clippedText } from "../../lib/clipped";
import { formatTimecode } from "../../lib/format";
import { markerName } from "../../lib/markers";
import { useShortcut } from "../../lib/shortcuts";
import { useClippedMoments } from "../../state/clippedMoments";
import { useUi, type MomentsFilter, type MomentsSort } from "../../state/ui";
import { goToMarker, goToMoment, momentInTime, selectMoment, useView } from "../../state/view";
import { Button, IconButton } from "../ui/Button";
import { Segmented } from "../ui/Segmented";
import { Tip } from "../ui/Tooltip";
import { EmptyState } from "../ui/misc";
import type { Analysis } from "../editor/useAnalysis";
import { Detection } from "./Detection";

/** Goes to moment `i` and plays it. */
function goTo(spikes: Spike[], i: number) {
  const s = spikes[i];
  if (s) goToMoment(i, s.startS);
}

/** Makes moment `i` the export selection. */
function selectRegion(spikes: Spike[], i: number) {
  const s = spikes[i];
  if (!s) return;
  selectMoment(i);
  useView.getState().setSelection(s.startS, s.endS);
}

/** Props for a clickable row that Enter activates too. Space stays the player's (`data-row`, see `shortcuts.ts`). */
function activate(run: () => void) {
  return {
    role: "button",
    tabIndex: 0,
    "data-row": true,
    onClick: run,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.target !== e.currentTarget || e.key !== "Enter") return;
      e.preventDefault();
      run();
    },
  };
}

type Item = { kind: "loud"; rank: number; spike: Spike } | { kind: "marker"; index: number; marker: Marker };

const time = (it: Item) => (it.kind === "loud" ? it.spike.startS : it.marker.videoTimeS);

const filters = (laughs: boolean): { value: MomentsFilter; label: string }[] => [
  { value: "all", label: "All" },
  { value: "loud", label: laughs ? "Laughs" : "Loud" },
  { value: "markers", label: "Markers" },
];

/** Why the list has no moments, or loud ones instead of laughs, while that is the case. */
function AnalysisBanner({ analysis }: { analysis: Analysis }) {
  const { status, laugh } = analysis;
  if (status.kind === "failed" || status.kind === "cancelled") {
    const text = status.kind === "failed" ? `Analysis failed: ${status.message}` : "Analysis cancelled";
    return (
      <div className="laugh-banner">
        <TriangleAlert size={15} className="warn" aria-hidden />
        <span className="break-words">{text}</span>
        <Button size="sm" variant="ghost" icon={<RotateCcw size={13} />} onClick={analysis.retry}>
          Analyse again
        </Button>
      </div>
    );
  }
  if (status.kind === "running") return null;
  if (laugh.kind === "running") {
    return (
      <div className="laugh-banner">
        <Laugh size={15} className="faint" aria-hidden />
        <span className="truncate">Loud moments until laughs are found</span>
      </div>
    );
  }
  if (laugh.kind === "unavailable" || laugh.kind === "failed") {
    return (
      <div className="laugh-banner">
        <TriangleAlert size={15} className="warn" aria-hidden />
        <span className="truncate" title={laugh.message}>
          {laugh.kind === "unavailable" ? "Laughter detection unavailable" : "Laughter detection failed"}: showing loud moments.
        </span>
        <Button size="sm" variant="ghost" icon={<RotateCcw size={13} />} onClick={analysis.retryLaugh} title={laugh.message}>
          Retry
        </Button>
      </div>
    );
  }
  return null;
}

const SORTS: { value: MomentsSort; label: string }[] = [
  { value: "rank", label: "Rank" },
  { value: "time", label: "Time" },
];

/** The check on the row of a clipped moment; its tooltip names the clips. Keeps its place on the other rows. */
function ClippedCheck({ names }: { names: readonly string[] | null }) {
  if (!names) return <span className="moment-check" />;
  const text = clippedText(names);
  return (
    <Tip label={text}>
      <span className="moment-check" role="img" aria-label={text}>
        <Check size={14} aria-hidden />
      </span>
    </Tip>
  );
}

/** Laughs (or loud moments) and Steam markers in one list, with the detection tuning on top. */
export function MomentsTab({ detail, analysis }: { detail: SessionDetail; analysis: Analysis }) {
  const { spikes, params, busy, detector } = analysis;
  const laughs = detector === "laughter";
  const MomentIcon = laughs ? Laugh : AudioWaveform;
  const selected = useView((s) => s.selectedSpike);
  const filter = useUi((s) => s.momentsFilter);
  const sort = useUi((s) => s.momentsSort);
  const clipped = useClippedMoments(detail.summary.id, spikes);
  const listRef = useRef<HTMLUListElement>(null);
  const maxScore = useMemo(() => Math.max(1e-6, ...spikes.map((s) => s.score)), [spikes]);

  const items = useMemo(() => {
    const loud: Item[] = filter === "markers" ? [] : spikes.map((spike, rank) => ({ kind: "loud", rank, spike }));
    const markers: Item[] = filter === "loud" ? [] : detail.markers.map((marker, index) => ({ kind: "marker", index, marker }));
    // Rank order: loud moments by rank, then the markers in time order.
    return sort === "rank" ? [...loud, ...markers] : [...loud, ...markers].sort((a, b) => time(a) - time(b));
  }, [spikes, detail.markers, filter, sort]);

  // N/P step by rank, Shift+N/Shift+P in time order, S selects the region.
  const has = spikes.length > 0;
  useShortcut(
    "selectSpike",
    () => {
      const i = useView.getState().selectedSpike;
      if (i === null) return false;
      selectRegion(spikes, i);
    },
    has,
  );
  const step = (dir: 1 | -1) => {
    const cur = useView.getState().selectedSpike ?? (dir === 1 ? -1 : spikes.length);
    goTo(spikes, Math.min(Math.max(cur + dir, 0), spikes.length - 1));
  };
  const stepInTime = (dir: 1 | -1) => goTo(spikes, momentInTime(spikes, dir));
  useShortcut("nextSpike", () => step(1), has);
  useShortcut("prevSpike", () => step(-1), has);
  useShortcut("nextSpikeTime", () => stepInTime(1), has);
  useShortcut("prevSpikeTime", () => stepInTime(-1), has);

  // Also when the closed right column opens.
  const columnOpen = useUi((s) => s.rightOpen);
  useEffect(() => {
    if (selected === null) return;
    listRef.current?.querySelector(`[data-rank="${selected}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selected, columnOpen]);

  const ready = analysis.status.kind === "ready";
  const running = analysis.status.kind === "running" && filter !== "markers";

  return (
    <div className="moments-tab">
      <Detection
        detector={detector}
        params={params}
        onChange={analysis.changeParams}
        onReset={analysis.resetParams}
        count={spikes.length}
        busy={busy}
        gameName={detail.summary.gameName}
      />
      <AnalysisBanner analysis={analysis} />
      <div className="moments-controls">
        <Segmented label="Show" size="sm" value={filter} options={filters(laughs)} onChange={(f) => useUi.getState().set({ momentsFilter: f })} />
        <span className="spacer" />
        <Segmented label="Sort" size="sm" value={sort} options={SORTS} onChange={(s) => useUi.getState().set({ momentsSort: s })} />
      </div>

      {items.length === 0 ? (
        <EmptyState icon={<MomentIcon size={22} />} title={running ? "Analysing audio…" : "Nothing here"} className={`compact ${running ? "late" : ""}`}>
          <p className="muted">
            {filter === "markers"
              ? "No Steam markers in this recording."
              : ready
                ? `No ${laughs ? "laughs" : "loud moments"} found. Try a higher sensitivity.`
                : running
                  ? "Moments appear when the analysis is done."
                  : "Moments are found by the analysis of the audio."}
          </p>
        </EmptyState>
      ) : (
        <ul className="moments" ref={listRef}>
          {items.map((it) =>
            it.kind === "loud" ? (
              <li
                key={`l${it.rank}-${it.spike.startS}`}
                data-rank={it.rank}
                className={`moment loud ${it.rank === selected ? "selected" : ""} ${clipped[it.rank] ? "clipped" : ""}`}
                {...activate(() => goTo(spikes, it.rank))}
              >
                <MomentIcon size={15} className="moment-icon" aria-hidden />
                <span className="moment-rank num">#{it.rank + 1}</span>
                <span className="moment-time num">{formatTimecode(it.spike.startS)}</span>
                <span className="moment-len num faint">{(it.spike.endS - it.spike.startS).toFixed(1)} s</span>
                <span
                  className="score"
                  title={laughs ? `Laughter ${Math.round(it.spike.score * 100)} %` : `Score ${it.spike.score.toFixed(1)}`}
                >
                  <span style={{ width: `${(it.spike.score / maxScore) * 100}%` }} />
                </span>
                <ClippedCheck names={clipped[it.rank]} />
                <span className="moment-actions">
                  <IconButton
                    label="Select for export"
                    shortcut="selectSpike"
                    size="sm"
                    icon={<Brackets size={14} />}
                    onClick={(e) => {
                      e.stopPropagation();
                      goTo(spikes, it.rank);
                      selectRegion(spikes, it.rank);
                    }}
                  />
                  <IconButton
                    label="Play from here"
                    size="sm"
                    icon={<Play size={14} />}
                    onClick={(e) => {
                      e.stopPropagation();
                      goTo(spikes, it.rank);
                    }}
                  />
                </span>
              </li>
            ) : (
              <li
                key={`m${it.index}`}
                className={`moment marker marker-${it.marker.kind}`}
                {...activate(() => goToMarker(it.marker.videoTimeS))}
              >
                {it.marker.kind === "error" ? (
                  <TriangleAlert size={15} className="moment-icon" aria-hidden />
                ) : (
                  <Flag size={15} className="moment-icon" aria-hidden />
                )}
                <span className="moment-title truncate" title={markerName(it.marker)}>
                  {markerName(it.marker)}
                </span>
                <span className="moment-time num">{formatTimecode(it.marker.videoTimeS)}</span>
                <span className="moment-actions">
                  <IconButton
                    label="Play from here"
                    size="sm"
                    icon={<Play size={14} />}
                    onClick={(e) => {
                      e.stopPropagation();
                      goToMarker(it.marker.videoTimeS);
                    }}
                  />
                </span>
              </li>
            ),
          )}
        </ul>
      )}
      {detail.markersOutside > 0 && filter !== "loud" && (
        <p className="moments-footer faint">
          {detail.markersOutside} more marker{detail.markersOutside === 1 ? "" : "s"} outside the video on disk.
        </p>
      )}
    </div>
  );
}
