import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Laugh } from "lucide-react";
import type { Laughter } from "../../bindings";
import { planRetime, RETIME, turnBoundaries, type RetimeMode, type Turn, type Word } from "../../lib/correctionModel";
import { formatDuration } from "../../lib/format";
import { LAUGH_H, laneLayout, pxToTime, ROW_H, RULER_H, ticksBetween, tickStep, WAVE_H, wheelIntent } from "../../lib/laneGeometry";
import type { WaveformTiles } from "../../lib/waveform";
import { Kbd } from "../ui/misc";
import { ClipWaveformRow } from "./ClipWaveformRow";
import { laneFollowTick, lanePlaying, panLane, resetLane, scrollLaneTo, setLaneSize, useClipLaneView, zoomLaneAround } from "./laneView";
import { useClipPlayback, useCurrentWordIds } from "./playback";
import { speakerColor } from "./speakers";
import { BLOCK_INSET, WordBlock } from "./WordBlock";

/** A selected time range on the lane, in seconds of the clip; `a <= b`. */
export type Range = { a: number; b: number };

const RULER = RULER_H;
const ROW = ROW_H;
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
  /** A click on a word block: select the word and seek to it. */
  onSelectWord: (word: Word) => void;
  /** An edge handle of word `id` was dropped: `mode` is the edge, `t` where it was dropped (unclamped). */
  onRetime: (id: string, mode: RetimeMode, t: number) => void;
  onSeek: (t: number) => void;
  /** The line between neighbouring turns of two Speakers was dragged to second `at`. */
  onBoundary: (before: Turn, after: Turn, at: number) => void;
  duration: number;
  laughter: readonly Laughter[];
  /** The Clip's waveform, a row under the Speaker rows; `null` leaves the row out. */
  waveform: WaveformTiles | null;
};

/**
 * The Speakers lane: a row per Speaker (numbered for 1–9) holding its turns as a faint background
 * and its words as blocks (`WordBlock`: added, unsure, current and selected marks), laughter
 * read-only. Dragging selects a range; clicking a word selects it and seeks; clicking a turn's
 * background selects the turn and seeks; clicking elsewhere clears the selection and seeks.
 * Dragging a block's edge handle retimes that edge, previewed live (`planRetime`), once on drop.
 * Dragging the line between two consecutive turns of different Speakers that do not overlap moves
 * words across it.
 *
 * The labels column stays put while the track scrolls sideways. The wheel zooms around the pointer
 * (Ctrl/Cmd+wheel and a pinch too), Shift+wheel, a sideways swipe and the scrollbar pan, and the view
 * follows playback (`laneView.ts`). Positions are percentages of the track, which is as wide as
 * the zoom makes the whole Clip.
 *
 * With a waveform, its row sits between the Speaker rows and Laughter (`laneLayout`'s `waveY`). It takes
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
  onSelectWord,
  onRetime,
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
  /** A word edge being dragged: the word, the edge and where it is now. */
  const [retime, setRetime] = useState<{ id: string; mode: RetimeMode; t: number } | null>(null);
  const pct = (s: number) => `${(s / duration) * 100}%`;
  const rowOf = (label: string) => labels.indexOf(label);
  const layout = laneLayout(labels.length, { wave: waveform !== null });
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
  /** While an edge is dragged: the spans it would give, the word's and a neighbour's sharing the edge. */
  const live = new Map((retime ? planRetime(words, retime.id, retime.mode, retime.t, duration) : []).map((c) => [c.id, c]));

  const timeAt = (x: number) => {
    const r = trackRef.current?.getBoundingClientRect();
    return r && r.width > 0 ? Math.min(duration, Math.max(0, ((x - r.left) / r.width) * duration)) : 0;
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.currentTarget;
    const x0 = e.clientX;
    const t0 = timeAt(x0);
    const el = e.target as HTMLElement;
    const boundaryIdx = el.dataset.boundary;
    const turnIdx = el.closest<HTMLElement>("[data-turn]")?.dataset.turn;
    const wordId = el.closest<HTMLElement>("[data-word]")?.dataset.word;
    const word = wordId === undefined ? undefined : words.find((w) => w.id === wordId);
    const handle = word ? (el.dataset.handle as RetimeMode | undefined) : undefined;
    // An edge handle: the dragged edge's new time, unclamped (planRetime clamps).
    const edgeAt = (ev: PointerEvent) => (handle === RETIME.END ? (word as Word).end : (word as Word).start) + timeAt(ev.clientX) - t0;
    target.setPointerCapture(e.pointerId);
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (Math.abs(ev.clientX - x0) > 3) moved = true;
      if (!moved) return;
      const t = timeAt(ev.clientX);
      if (boundaryIdx !== undefined) setDrag({ i: Number(boundaryIdx), t });
      else if (word && handle) setRetime({ id: word.id, mode: handle, t: edgeAt(ev) });
      else onRange({ a: Math.min(t0, t), b: Math.max(t0, t) });
    };
    const up = (ev: PointerEvent) => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      if (word && handle) {
        setRetime(null);
        if (ev.type !== "pointerup") return;
        if (moved) onRetime(word.id, handle, edgeAt(ev));
        else onSelectWord(word);
        return;
      }
      if (boundaryIdx !== undefined) {
        setDrag(null);
        const i = Number(boundaryIdx);
        if (moved && ev.type === "pointerup") onBoundary(turns[i], turns[i + 1], timeAt(ev.clientX));
        return;
      }
      if (moved || ev.type !== "pointerup") return;
      if (word) onSelectWord(word);
      else if (turnIdx !== undefined) onSelectTurn(turns[Number(turnIdx)]);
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
          {turns.map((tu, k) => (
            <div
              key={k}
              data-turn={k}
              className="sl-turn"
              title={`${nameOf(tu.speaker)} · ${tu.words.map((x) => x.text).join(" ")}`}
              style={{
                left: pct(tu.start),
                width: pct(Math.max(0.12, tu.end - tu.start)),
                top: layout.rowTop(rowOf(tu.speaker)) + 2,
                height: ROW - 4,
                background: speakerColor(tu.speaker),
              }}
            />
          ))}
          {words.map((raw) => {
            const span = live.get(raw.id);
            const w = span ? { ...raw, start: span.start, end: span.end } : raw;
            return (
              <WordBlock
                key={w.id}
                id={w.id}
                text={w.text}
                start={w.start}
                end={w.end}
                left={(w.start / duration) * 100}
                width={((w.end - w.start) / duration) * 100}
                top={layout.rowTop(rowOf(w.speaker)) + BLOCK_INSET}
                height={ROW - 2 * BLOCK_INSET}
                px={(w.end - w.start) * pxPerSecond}
                color={speakerColor(w.speaker)}
                unsure={w.unsure}
                added={w.added === true}
                selected={selected.has(w.id)}
                current={current.has(w.id)}
                retiming={retime?.id === w.id}
              />
            );
          })}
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
