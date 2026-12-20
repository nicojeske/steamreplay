import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Laugh } from "lucide-react";
import type { Laughter } from "../../bindings";
import { turnBoundaries, type Turn, type Word } from "../../lib/correctionModel";
import { formatDuration } from "../../lib/format";
import { LAUGH_H, laneLayout, pxToTime, ROW_H, RULER_H, ticksBetween, tickStep, WAVE_H, wheelIntent, WORDS_H } from "../../lib/laneGeometry";
import type { WaveformTiles } from "../../lib/waveform";
import { Kbd } from "../ui/misc";
import { ClipWaveformRow } from "./ClipWaveformRow";
import { laneFollowTick, lanePlaying, panLane, resetLane, scrollLaneTo, setLaneSize, useClipLaneView, zoomLaneAround } from "./laneView";
import { useClipPlayback, useCurrentWordIds } from "./playback";
import { speakerColor } from "./speakers";

/** A selected time range on the lane, in seconds of the clip; `a <= b`. */
export type Range = { a: number; b: number };

const RULER = RULER_H;
const ROW = ROW_H;
const TICKS = WORDS_H;
const LAUGH = LAUGH_H;

type Props = {
  words: readonly Word[];
  turns: readonly Turn[];
  labels: readonly string[];
  nameOf: (label: string) => string;
  suggestionOf: (label: string) => string | null;
  selected: ReadonlySet<string>;
  range: Range | null;
  onRange: (range: Range | null) => void;
  onSelectTurn: (turn: Turn) => void;
  onSeek: (t: number) => void;
  /** The line between neighbouring turns of two Speakers was dragged to second `at`. */
  onBoundary: (before: Turn, after: Turn, at: number) => void;
  duration: number;
  laughter: readonly Laughter[];
  /** The Clip's waveform, a row under the words; `null` leaves the row out. */
  waveform: WaveformTiles | null;
};

/**
 * The Speakers lane: a row per Speaker (numbered for 1–9) with turn bars over word ticks, unsure
 * words marked, every word being spoken highlighted, laughter read-only. Dragging selects a range;
 * clicking a turn selects it and seeks; clicking elsewhere clears the selection and seeks; dragging
 * the line between two consecutive turns of different Speakers that do not overlap moves words
 * across it.
 *
 * The labels column stays put while the track scrolls sideways. The wheel zooms around the pointer
 * (Ctrl/Cmd+wheel and a pinch too), Shift+wheel, a sideways swipe and the scrollbar pan, and the view
 * follows playback (`laneView.ts`). Positions are percentages of the track, which is as wide as
 * the zoom makes the whole Clip.
 *
 * With a waveform, its row sits between the words and Laughter (`laneLayout`'s `waveY`). It takes
 * no gestures of its own: dragging on it selects a range, clicking seeks.
 */
export function SpeakersLane({
  words,
  turns,
  labels,
  nameOf,
  suggestionOf,
  selected,
  range,
  onRange,
  onSelectTurn,
  onSeek,
  onBoundary,
  duration,
  laughter,
  waveform,
}: Props) {
  const trackRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const viewStart = useClipLaneView((s) => s.start);
  const viewEnd = useClipLaneView((s) => s.end);
  const viewWidth = useClipLaneView((s) => s.width);
  const span = viewEnd - viewStart;
  const pxPerSecond = span > 0 ? viewWidth / span : 0;
  /** A boundary being dragged: its index and where it is now. */
  const [drag, setDrag] = useState<{ i: number; t: number } | null>(null);
  const pct = (s: number) => `${(s / duration) * 100}%`;
  const rowOf = (label: string) => labels.indexOf(label);
  const layout = laneLayout(labels.length, { words: true, wave: waveform !== null });
  const ticksY = layout.wordsY;
  const height = layout.trackHeight;
  const step = tickStep(pxPerSecond || 1);
  // The visible stretch and a span either side, so a scroll shows ticks before the view catches up.
  const rulerTicks = span > 0 ? ticksBetween(viewStart - span, viewEnd + span, step, duration) : [];
  const tickText = (s: number) => formatDuration(s, true) + (step < 1 ? (s % 1).toFixed(1).slice(1) : "");

  // A new lane shows the whole Clip; then the view follows the Clip's duration and the track's width.
  useLayoutEffect(() => resetLane(), []);
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const measure = () => setLaneSize(duration, el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [duration]);

  // The scroller shows the view's start; a scroll the view did not ask for is a manual pan.
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (el && pxPerSecond > 0) el.scrollLeft = viewStart * pxPerSecond;
  }, [viewStart, pxPerSecond]);
  const onScroll = () => {
    const el = scrollerRef.current;
    const { start, end, width } = useClipLaneView.getState();
    if (!el || end <= start || width <= 0) return;
    const pps = width / (end - start);
    if (Math.abs(el.scrollLeft - start * pps) >= 1.5) scrollLaneTo(el.scrollLeft / pps);
  };

  // Wheel and trackpad; a native listener, as it must not be passive.
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const { start, end, width } = useClipLaneView.getState();
      if (end <= start || width <= 0) return;
      const intent = wheelIntent(e);
      if ("pan" in intent) panLane((intent.pan * (end - start)) / width);
      else zoomLaneAround(intent.zoom, pxToTime({ start, end }, width, e.clientX - el.getBoundingClientRect().left - el.clientLeft));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // Playing resumes following, and the view pages along with the playhead.
  useEffect(
    () =>
      useClipPlayback.subscribe((s, prev) => {
        if (s.playing && !prev.playing) lanePlaying();
        if (s.playing && s.t !== prev.t) laneFollowTick(s.t);
      }),
    [],
  );

  const boundaries = turnBoundaries(turns);
  const current = new Set(useCurrentWordIds(words));

  const timeAt = (x: number) => {
    const r = trackRef.current?.getBoundingClientRect();
    return r && r.width > 0 ? Math.min(duration, Math.max(0, ((x - r.left) / r.width) * duration)) : 0;
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.currentTarget;
    const x0 = e.clientX;
    const t0 = timeAt(x0);
    const boundaryIdx = (e.target as HTMLElement).dataset.boundary;
    const turnIdx = (e.target as HTMLElement).closest<HTMLElement>("[data-turn]")?.dataset.turn;
    target.setPointerCapture(e.pointerId);
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (Math.abs(ev.clientX - x0) > 3) moved = true;
      if (!moved) return;
      const t = timeAt(ev.clientX);
      if (boundaryIdx !== undefined) setDrag({ i: Number(boundaryIdx), t });
      else onRange({ a: Math.min(t0, t), b: Math.max(t0, t) });
    };
    const up = (ev: PointerEvent) => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      if (boundaryIdx !== undefined) {
        setDrag(null);
        const i = Number(boundaryIdx);
        if (moved && ev.type === "pointerup") onBoundary(turns[i], turns[i + 1], timeAt(ev.clientX));
        return;
      }
      if (moved || ev.type !== "pointerup") return;
      if (turnIdx !== undefined) onSelectTurn(turns[Number(turnIdx)]);
      else {
        onRange(null);
        onSeek(t0);
      }
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  return (
    <div className="sl" aria-label="Speakers lane">
      <div className="sl-labels" style={{ height }}>
        <div style={{ height: RULER }} />
        {labels.map((l, i) => {
          const suggestion = suggestionOf(l);
          return (
            <div key={l} className="sl-label" style={{ height: ROW }}>
              <span style={{ visibility: i < 9 ? "visible" : "hidden" }} title={`Press ${i + 1} to move the selected words to this Speaker`}>
                <Kbd>{i + 1}</Kbd>
              </span>
              <span className="sl-swatch" style={{ background: speakerColor(l) }} />
              <span className="truncate">{nameOf(l)}</span>
              {suggestion && (
                <span className="suggestion-chip" title="Suggested by Fireshare's voice model, not confirmed">
                  {suggestion}
                </span>
              )}
            </div>
          );
        })}
        <div className="sl-label faint" style={{ height: TICKS }}>
          Words
        </div>
        {waveform && (
          <div className="sl-label faint" style={{ height: WAVE_H }}>
            Audio
          </div>
        )}
        <div className="sl-label faint" style={{ height: LAUGH }}>
          <Laugh size={11} aria-hidden /> Laughter
        </div>
      </div>
      <div className="sl-scroller" ref={scrollerRef} onScroll={onScroll}>
        <div className="sl-track" ref={trackRef} style={{ height, width: `${span > 0 ? (duration / span) * 100 : 100}%` }} onPointerDown={onPointerDown}>
          {rulerTicks.map((s) => (
            <div key={s} className="sl-tick" style={{ left: pct(s), height }}>
              <span>{tickText(s)}</span>
            </div>
          ))}
          {labels.map((l, i) => (
            <div key={l} className="sl-row" style={{ top: RULER + i * ROW, height: ROW }} />
          ))}
          {turns.map((tu, k) => {
            const w = Math.max(0.12, tu.end - tu.start);
            return (
              <div
                key={k}
                data-turn={k}
                className="sl-turn"
                title={`${nameOf(tu.speaker)} · ${tu.words.map((x) => x.text).join(" ")}`}
                style={{ left: pct(tu.start), width: pct(w), top: RULER + rowOf(tu.speaker) * ROW + 4, height: ROW - 8, background: speakerColor(tu.speaker) }}
              >
                {tu.words
                  .filter((x) => x.unsure)
                  .map((x) => (
                    <span key={x.id} className="sl-unsure" style={{ left: `${((x.start - tu.start) / w) * 100}%` }} />
                  ))}
              </div>
            );
          })}
          {words.map((w) => (
            <div
              key={w.id}
              className={`sl-word ${w.unsure ? "unsure" : ""} ${w.touched ? "edited" : ""} ${w.added ? "added" : ""} ${selected.has(w.id) ? "selected" : ""} ${current.has(w.id) ? "current" : ""}`}
              title={`${w.text} (${w.start.toFixed(2)}–${w.end.toFixed(2)} s)${w.unsure ? " · unsure" : ""}`}
              style={{
                left: pct(w.start),
                width: `max(2px, ${pct(w.end - w.start)})`,
                top: ticksY + 3,
                height: TICKS - 6,
                background: w.unsure ? "var(--warn)" : speakerColor(w.speaker),
              }}
            />
          ))}
          {waveform && <ClipWaveformRow tiles={waveform} top={layout.waveY} height={WAVE_H} duration={duration} />}
          {laughter.map((l, k) => (
            <div
              key={k}
              className="sl-laugh"
              title="Laughter (not editable)"
              style={{ left: pct(l.start), width: `max(2px, ${pct(l.end - l.start)})`, top: layout.laughY + 2, height: LAUGH - 4 }}
            />
          ))}
          {boundaries.map(({ i, a, b, at }) => {
            const ra = rowOf(a.speaker);
            const rb = rowOf(b.speaker);
            const dragging = drag?.i === i;
            return (
              <div
                key={`b${i}`}
                data-boundary={i}
                className={`sl-boundary ${dragging ? "dragging" : ""}`}
                title="Drag to move words across this turn boundary"
                style={{ left: pct(dragging ? drag.t : at), top: RULER + Math.min(ra, rb) * ROW + 3, height: (Math.abs(ra - rb) + 1) * ROW - 6 }}
              />
            );
          })}
          {range && <div className="sl-selection" style={{ left: pct(range.a), width: pct(range.b - range.a), top: RULER, height: height - RULER }} />}
          <Playhead duration={duration} height={height} />
        </div>
      </div>
    </div>
  );
}

/** Its own component, so only the line re-renders while the clip plays. */
function Playhead({ duration, height }: { duration: number; height: number }) {
  const t = useClipPlayback((s) => s.t);
  return <div className="sl-playhead" style={{ left: `${(Math.min(Math.max(t, 0), duration) / duration) * 100}%`, height }} />;
}
