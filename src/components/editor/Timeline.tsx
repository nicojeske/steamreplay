import { useMemo, useRef, useState, type ReactNode } from "react";
import type { ChunkInventory, Gap, Marker, Spike } from "../../bindings";
import { blocksHeight } from "../../lib/blockLayout";
import type { LaneMark } from "../../lib/exportMarks";
import { formatDuration } from "../../lib/format";
import { itemInTime, segmentBoxes, STRIP_H, timeToPx } from "../../lib/laneGeometry";
import { goneSince, hasSound, isThin, timelineHeights, TRACK_LANE_H, type TrackWaves } from "../../lib/trackLanes";
import { TRACKS } from "../../lib/tracks";
import { formatLaughThreshold } from "../../lib/spikeTuning";
import { inTimeOrder, outerBounds } from "../../lib/suggestions";
import type { WaveformTiles } from "../../lib/waveform";
import type { ClippedMoments } from "../../state/clippedMoments";
import { useSelectionSegments } from "../../state/cutting";
import { selectHighlight, shownSegments, useHighlights, useRecords, useShownSegmentChanges } from "../../state/highlights";
import { useUi, type TrackId } from "../../state/ui";
import { goToMarker, goToMoment, momentInTime, reveal, useView } from "../../state/view";
import { Ticks } from "../tracks/marks";
import { THIN_H, Track } from "../tracks/Track";
import { TrackFrame } from "../tracks/TrackFrame";
import { TrackStrip } from "../tracks/TrackStrip";
import { Wave } from "../tracks/Wave";
import { kindColour } from "../ui/kinds";
import { LoadFailedLine } from "../ui/states";
import { ExportsLane } from "./ExportsLane";
import { HighlightsLane } from "./HighlightsLane";
import { HoverCard } from "./HoverCard";
import { CURVE_H, LaughLane } from "./LaughLane";
import { LoudnessLane } from "./LoudnessLane";
import { MarkersLane } from "./MarkersLane";
import { MomentsLane } from "./MomentsLane";
import { Playhead, TimelineOver } from "./TimelineOver";
import { TrackLanes } from "./TrackLanes";
import { setTimelineHover } from "./timelineHover";
import { panTimeline, useTimelineGestures } from "./useTimelineGestures";

/** A track with one row of exports or markers, and the least height of the Mix's waveform. */
const ROW_H = 24;
const WAVE_H = 62;

type Props = {
  /** Session id. */
  id: string;
  gameName: string;
  /** `null` until the audio is analysed: the waveform is missing, and the curve. */
  tiles: WaveformTiles | null;
  /** In the Moments track while there is no waveform. */
  analysisStatus: ReactNode;
  spikes: Spike[];
  /** Which of `spikes` are clipped, and by what. */
  clipped: ClippedMoments;
  /** `spikes` are laughs, not loud moments. */
  laughs: boolean;
  /** Laughs are still being found. */
  finding: boolean;
  /** The waveforms of a Nightcap Recording's Tracks; `null`: it has none, or their lanes are switched off. */
  trackWaves: TrackWaves | null;
  /** The Mix's analysis failed or was cancelled. */
  noMix: boolean;
  exports: readonly LaneMark[];
  /** Why the exports could not be read, and reads them again. */
  exportsError: string | null;
  onRetryExports: () => void;
  markers: Marker[];
  gaps: Gap[];
  /** The Recording's chunks. */
  chunks: Pick<ChunkInventory, "first">;
  /** Chunk length: the hover frames are one per chunk. */
  segS: number;
  /** Laughter or Loudness as a track of its own, with this threshold; `null`: switched off. */
  curve: { laughThreshold: number; thresholdDb: number } | null;
};

const seekTo = (t: number) => {
  useView.getState().seek(t);
  reveal(t);
};

/**
 * ‹ and › of a track whose items can't be selected: goes to the one before or after the playhead.
 * While playback just runs on from the one it went to, that one doesn't count.
 */
function useSteps(starts: readonly number[], go: (i: number) => void) {
  const last = useRef({ i: -1, seekSeq: -1 });
  return (dir: 1 | -1) => {
    const { playheadS, seekSeq } = useView.getState();
    const i = itemInTime(starts, dir, playheadS, last.current.seekSeq === seekSeq ? last.current.i : null);
    if (i < 0) return;
    go(i);
    last.current = { i, seekSeq: useView.getState().seekSeq };
  };
}

/** The recording as named tracks, with the ruler on top and all of the recording as a strip at the bottom. */
export function Timeline({
  id,
  gameName,
  tiles,
  analysisStatus,
  spikes,
  clipped,
  laughs,
  finding,
  trackWaves,
  noMix,
  exports,
  exportsError,
  onRetryExports,
  markers,
  gaps,
  chunks,
  segS,
  curve,
}: Props) {
  const [width, setWidth] = useState(0);
  /** For all tracks, px. */
  const [room, setRoom] = useState(0);
  const start = useView((s) => s.viewStartS);
  const end = useView((s) => s.viewEndS);
  const duration = useView((s) => s.durationS);
  const view = useMemo(() => ({ start, end }), [start, end]);
  const gestures = useTimelineGestures(width);
  const records = useRecords(id);
  const highlights = useMemo(() => inTimeOrder(records ?? []), [records]);
  const hidden = useUi((s) => s.hiddenTracks);
  const drawn = width > 0 && end > start;
  // The Mix's waveform can be of before a trim, until it is analysed again.
  const mixGoneS = tiles ? goneSince(tiles.meta, chunks, segS) : 0;

  const eye = (track: TrackId) => ({
    hidden: hidden.includes(track),
    onToggle: () => useUi.getState().set({ hiddenTracks: hidden.includes(track) ? hidden.filter((t) => t !== track) : [...hidden, track] }),
  });
  const noExports = exports.length === 0 && exportsError === null;
  const thinOr = (track: TrackId, height: number, empty = false) => (empty || hidden.includes(track) ? THIN_H : height);
  /** One that takes its share of extra room with the others like it if it has a waveform (`sound`), unless it is hidden. */
  const shares = (track: TrackId, height: number, { empty, sound }: { empty: boolean; sound: boolean }) => ({
    least: thinOr(track, height, empty),
    grows: sound && !hidden.includes(track),
  });
  // An error is as high as a lane but needs no more.
  const lanes = trackWaves
    ? TRACKS.map(({ key }) => shares(key, TRACK_LANE_H, { empty: isThin(trackWaves[key]), sound: hasSound(trackWaves[key]) }))
    : [];
  const noHighlights = highlights.length === 0 || hidden.includes("highlights");
  const {
    highlightRows: rows,
    heights: [, ...laneHeights],
  } = timelineHeights(
    room,
    noHighlights ? null : highlights.length,
    [shares("moments", WAVE_H, { empty: false, sound: true }), ...lanes],
    (noHighlights ? THIN_H : 0) +
      thinOr("exports", ROW_H, noExports) +
      thinOr("markers", ROW_H, markers.length === 0) +
      (curve ? thinOr("curve", CURVE_H + 1) : 0),
  );

  const stepHighlight = (dir: 1 | -1) => {
    const { playheadS } = useView.getState();
    // From the selected one while the playhead is in it, else from the playhead.
    const at = highlights.findIndex((r) => r.id === useHighlights.getState().selectedId);
    const range = at < 0 ? null : outerBounds({ segments: shownSegments(highlights[at]) });
    const inIt = range !== null && playheadS >= range.startS && playheadS <= range.endS;
    const next = inIt ? at + dir : itemInTime(highlights.map((r) => outerBounds(r).startS), dir, playheadS);
    if (highlights[next]) selectHighlight(highlights[next]);
  };
  const stepMoment = (dir: 1 | -1) => {
    const i = momentInTime(spikes, dir);
    if (spikes[i]) goToMoment(i, spikes[i].startS);
  };
  const stepExport = useSteps(useMemo(() => exports.map((m) => m.startS), [exports]), (i) => seekTo(exports[i].startS));
  const stepMarker = useSteps(useMemo(() => markers.map((m) => m.videoTimeS), [markers]), (i) => goToMarker(markers[i].videoTimeS));

  return (
    <>
      <TrackFrame
        {...gestures}
        width={width}
        onWidth={setWidth}
        onRoom={setRoom}
        corner={<Clock />}
        ruler={drawn && <Ticks view={view} width={width} duration={duration} />}
        over={drawn && <TimelineOver view={view} width={width} gaps={gaps} />}
        strip={
          <TrackStrip
            label="Whole recording"
            duration={duration}
            view={view}
            width={width}
            onPan={panTimeline}
            onHover={(at) => setTimelineHover(at && { x: at.clientX, y: at.clientY, t: Math.min(Math.max(0, at.t), duration), tip: null })}
          >
            {drawn && <WholeRecording tiles={tiles} goneS={mixGoneS} duration={duration} width={width} id={id} />}
          </TrackStrip>
        }
      >
        <Track
          eye={eye("highlights")}
          name="Highlights"
          count={highlights.length}
          hint="Claude's suggestions: outlined are pending, filled are kept. Click one to select it, then click one of its segments to trim it."
          steps={{ item: "highlight", go: stepHighlight }}
          height={blocksHeight(rows) + 1}
          empty={highlights.length === 0}
        >
          {drawn && <HighlightsLane sessionId={id} records={highlights} view={view} width={width} rows={rows} />}
        </Track>
        <Track
          eye={eye("moments")}
          name={laughs ? "Moments" : "Loud moments"}
          count={tiles ? spikes.length : undefined}
          hint="The waveform, coloured where a moment is, with its rank. Double-click a moment to zoom to it."
          steps={tiles ? { item: "moment", go: stepMoment } : undefined}
          height={WAVE_H}
          grow
          className="track-moments"
        >
          {!tiles && analysisStatus}
          {drawn && tiles && <MomentsLane tiles={tiles} spikes={spikes} clipped={clipped} finding={finding} view={view} width={width} goneS={mixGoneS} />}
        </Track>
        {trackWaves && (
          <TrackLanes
            waves={trackWaves}
            noMix={noMix}
            chunks={chunks}
            segS={segS}
            heights={laneHeights}
            eye={eye}
            view={view}
            width={drawn ? width : 0}
            moments={{ spikes, clipped, finding, laughs }}
          />
        )}
        <Track
          eye={eye("exports")}
          name="Exports"
          count={exports.length === 0 && !noExports ? undefined : exports.length}
          hint="Clips you exported from this recording. Click one to select its range and see what you can do with it."
          steps={{ item: "export", go: stepExport }}
          height={ROW_H}
          empty={noExports}
        >
          {exports.length === 0 && exportsError !== null && (
            <LoadFailedLine
              className="is-compact"
              title="Exports could not be read"
              message={exportsError}
              onRetry={(e) => {
                // Not a click on the track, which seeks.
                e.preventDefault();
                onRetryExports();
              }}
            />
          )}
          {drawn && <ExportsLane marks={exports} sessionId={id} gameName={gameName} view={view} width={width} />}
        </Track>
        <Track
          eye={eye("markers")}
          name="Markers"
          count={markers.length}
          hint="Markers kept with the recording. Click one to go to it."
          steps={{ item: "marker", go: stepMarker }}
          height={ROW_H}
          empty={markers.length === 0}
        >
          {drawn && <MarkersLane markers={markers} view={view} width={width} />}
        </Track>
        {curve && tiles && (
          <Track
            eye={eye("curve")}
            name={laughs ? "Laughter" : "Loudness"}
            hint={
              laughs
                ? `Laughter probability (log scale); the line is the threshold (${formatLaughThreshold(curve.laughThreshold)})`
                : `Loudness above the baseline; the line is the threshold (${curve.thresholdDb.toFixed(1)} dB)`
            }
            height={CURVE_H + 1}
          >
            {laughs ? (
              <LaughLane sessionId={id} threshold={curve.laughThreshold} />
            ) : (
              <LoudnessLane tiles={tiles} thresholdDb={curve.thresholdDb} spikes={spikes} />
            )}
          </Track>
        )}
      </TrackFrame>
      <HoverCard id={id} segS={segS} />
    </>
  );
}

/** The playhead's time, in the ruler's header. */
function Clock() {
  const t = useView((s) => Math.floor(s.playheadS));
  return <span className="timeline-clock num">{formatDuration(t)}</span>;
}

/** What the strip shows of the whole recording: waveform, highlights in their kind's colour, selection, playhead. */
function WholeRecording({ tiles, goneS, duration, width, id }: { tiles: WaveformTiles | null; goneS: number; duration: number; width: number; id: string }) {
  const records = useRecords(id);
  useShownSegmentChanges();
  const selection = useSelectionSegments();
  const whole = useMemo(() => ({ start: 0, end: duration }), [duration]);
  const toX = (t: number) => timeToPx(whole, width, t);
  return (
    <>
      {tiles && <Wave tiles={tiles} view={whole} width={width} height={STRIP_H} tilesFromS={goneS} coarse />}
      {inTimeOrder(records ?? []).map((r) =>
        segmentBoxes(shownSegments(r), toX, 2).map(({ x, w }, i) => (
          <div key={`${r.id}-${i}`} className="strip-highlight" style={{ left: x, width: w, background: kindColour(r.kind) }} />
        )),
      )}
      {selection && segmentBoxes(selection, toX, 2).map(({ x, w }, i) => <div key={i} className="strip-selection" style={{ left: x, width: w }} />)}
      <Playhead toX={toX} width={width} />
    </>
  );
}
