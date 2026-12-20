import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Laugh } from "lucide-react";
import type { Laughter } from "../../bindings";
import { turnBoundaries, type Turn, type Word } from "../../lib/correctionModel";
import { formatDuration } from "../../lib/format";
import { Kbd } from "../ui/misc";
import { useClipPlayback, useCurrentWordIds } from "./playback";
import { speakerColor } from "./speakers";

/** A selected time range on the lane, in seconds of the clip; `a <= b`. */
export type Range = { a: number; b: number };

const RULER = 18;
const ROW = 26;
const TICKS = 16;
const LAUGH = 14;
const TICK_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600];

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
};

/**
 * The Speakers lane: a row per Speaker (numbered for 1–9) with turn bars over word ticks, unsure
 * words marked, every word being spoken highlighted, laughter read-only. Dragging selects a range;
 * clicking a turn selects it and seeks; clicking elsewhere clears the selection and seeks; dragging
 * the line between two consecutive turns of different Speakers that do not overlap moves words
 * across it. It does not follow playback.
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
}: Props) {
  const trackRef = useRef<HTMLDivElement>(null);
  /** A boundary being dragged: its index and where it is now. */
  const [drag, setDrag] = useState<{ i: number; t: number } | null>(null);
  const pct = (s: number) => `${(s / duration) * 100}%`;
  const rowOf = (label: string) => labels.indexOf(label);
  const ticksY = RULER + labels.length * ROW;
  const height = ticksY + TICKS + LAUGH + 4;
  const step = TICK_STEPS.find((s) => duration / s <= 16) ?? TICK_STEPS[TICK_STEPS.length - 1];
  const rulerTicks = Array.from({ length: Math.floor(duration / step) + 1 }, (_, k) => k * step);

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
        <div className="sl-label faint" style={{ height: LAUGH }}>
          <Laugh size={11} aria-hidden /> Laughter
        </div>
      </div>
      <div className="sl-track" ref={trackRef} style={{ height }} onPointerDown={onPointerDown}>
        {rulerTicks.map((s) => (
          <div key={s} className="sl-tick" style={{ left: pct(s), height }}>
            <span>{formatDuration(s, true)}</span>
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
        {laughter.map((l, k) => (
          <div
            key={k}
            className="sl-laugh"
            title="Laughter (not editable)"
            style={{ left: pct(l.start), width: `max(2px, ${pct(l.end - l.start)})`, top: ticksY + TICKS + 2, height: LAUGH - 4 }}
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
  );
}

/** Its own component, so only the line re-renders while the clip plays. */
function Playhead({ duration, height }: { duration: number; height: number }) {
  const t = useClipPlayback((s) => s.t);
  return <div className="sl-playhead" style={{ left: `${(Math.min(Math.max(t, 0), duration) / duration) * 100}%`, height }} />;
}
