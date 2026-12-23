import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { Laugh } from "lucide-react";
import type { Laughter } from "../../bindings";
import { drawSpan, planGroupMove, planRetime, RETIME, turnBoundaries, type RetimeMode, type Span, type Turn, type Word } from "../../lib/correctionModel";
import { formatDuration } from "../../lib/format";
import {
  ADD_H,
  gestureFor,
  LAUGH_H,
  laneLayout,
  menuTargetFor,
  pxToTime,
  ROW_H,
  rowAtY,
  RULER_H,
  ticksBetween,
  tickStep,
  WAVE_H,
  wheelIntent,
  wordsInRect,
  zoneAt,
  type Gesture,
  type MenuTarget,
} from "../../lib/laneGeometry";
import type { WaveformTiles } from "../../lib/waveform";
import { Kbd } from "../ui/misc";
import { ClipWaveformRow } from "./ClipWaveformRow";
import { laneFollowTick, lanePlaying, panLane, resetLane, scrollLaneTo, setLaneSize, useClipLaneView, zoomLaneAround } from "./laneView";
import { useClipPlayback, useCurrentWordIds } from "./playback";
import { NEW_SPEAKER, speakerColor } from "./speakers";
import type { ClipSelection } from "./useClipSelection";
import { BLOCK_INSET, WordBlock } from "./WordBlock";
import { WordField, type FieldStep } from "./WordField";

/** A drag on empty row space shorter than this (seconds) is a click. */
const DRAW_MIN_S = 0.02;
/** Room kept for the floating field at the track's right end, px. */
const FIELD_W = 180;
/** The pointer must travel this far (px) before a press becomes a drag. */
const DRAG_PX = 3;
/** PROTOTYPE (#143): below this zoom (px per second) words are too narrow for their text, so a turn shows its text as a whole. */
const FAR = 75;
/** A block dragged below the last row, onto a new Speaker. */
const NEW_SPEAKER_COLOR = "var(--faint)";

/**
 * The lane's floating text field: on word `id`, or on a word not in the doc yet over `start`..`end`
 * of Speaker `label`: drawn (`draw`) or inserted after word `after` by the right-click menu (`insert`).
 */
export type LaneField =
  | { kind: "word"; id: string }
  | { kind: "draw"; label: string; start: number; end: number }
  | { kind: "insert"; label: string; start: number; end: number; after: string };

/** A right-click the lane wants a menu for: client `x`/`y`, what it landed on, the word under it, the row's Speaker and the time. */
export type LaneMenuRequest = { x: number; y: number; target: MenuTarget; word?: Word; label: string; t: number };

/** A pointer gesture once pressed: `move` runs once the pointer travelled past `DRAG_PX`, `up` on release (or a cancel). */
type Drag = { move: (ev: PointerEvent) => void; up: (ev: PointerEvent, moved: boolean) => void };

type Props = {
  words: readonly Word[];
  turns: readonly Turn[];
  labels: readonly string[];
  nameOf: (label: string) => string;
  suggestionOf: (label: string) => string | null;
  /** The selection: a drag on the ruler, the waveform or Laughter selects a time range (`onRange`); a click there or on empty space clears it. */
  selection: ClipSelection;
  /** An edge handle of word `id` was dropped: `mode` is the edge, `t` where it was dropped (unclamped). */
  onRetime: (id: string, mode: RetimeMode, t: number) => void;
  /** A block's body was dropped: words `ids` (the selection it is in) moved `dt` s (unclamped), to Speaker row `row` (`labels.length`: a new Speaker) or `null` to keep each Speaker. */
  onMoveWords: (ids: string[], dt: number, row: number | null) => void;
  /** A drag on empty space in Speaker `label`'s row drew `start`..`end` (clamped to its free gap). */
  onDraw: (label: string, start: number, end: number) => void;
  /** A double-click on word `id`: edit its text in the floating field. */
  onEditWord: (id: string) => void;
  /** A right-click on a word or on empty row space (the browser's own menu never opens on the lane). */
  onContextMenu: (request: LaneMenuRequest) => void;
  /** The floating text field, anchored above its block; `null`: none. */
  field: LaneField | null;
  onFieldDone: (text: string | null, step: FieldStep) => void;
  /** Off: words cannot be moved, retimed, drawn or edited, only selected. */
  editable: boolean;
  onSeek: (t: number) => void;
  /** The line between neighbouring turns of two Speakers was dragged to second `at`. */
  onBoundary: (before: Turn, after: Turn, at: number) => void;
  duration: number;
  laughter: readonly Laughter[];
  /** The Clip's waveform, a row under the Speaker rows; `null` leaves the row out. */
  waveform: WaveformTiles | null;
  /** PROTOTYPE (#143): what a Speaker track's header holds, and what stands below the last one. */
  header?: (label: string, index: number) => ReactNode;
  clock?: ReactNode;
  below?: ReactNode;
};

/**
 * The Speakers lane: a row per Speaker (numbered for 1–9) holding its turns as a faint background
 * and its words as blocks (`WordBlock`: added, unsure, current and selected marks), laughter
 * read-only. Pointer gestures, routed by `gestureFor`:
 * - a block's body drags freely, in time and across rows (below the last: a new Speaker), with the
 *   selection it is in, previewed live (`planGroupMove`; red when there is no room), once on drop;
 *   a click selects the word and seeks; Shift+click toggles it; a double-click edits its text;
 * - a block's edge handle retimes that edge, previewed live (`planRetime`), once on drop;
 * - a drag on empty space in a row (or over a turn's background) draws a word (`drawSpan`), whose
 *   text field then opens; under 20 ms it is a click: a turn's background selects the turn, empty
 *   space clears the selection, and both seek;
 * - Shift+drag on the rows selects the blocks a rectangle touches;
 * - a drag on the ruler, the waveform or Laughter selects a time range, a click there seeks;
 * - a right-click on a block or on empty row space opens the lane's menu (`onContextMenu`);
 * - the line between two consecutive turns of different Speakers that do not overlap moves words across it.
 *
 * The labels column stays put while the track scrolls sideways. The wheel zooms around the pointer
 * (Ctrl/Cmd+wheel and a pinch too), Shift+wheel, a sideways swipe and the scrollbar pan, and the view
 * follows playback (`laneView.ts`). Positions are percentages of the track, which is as wide as
 * the zoom makes the whole Clip.
 *
 * With a waveform, its row sits between the Speaker rows and Laughter (`laneLayout`'s `waveY`).
 */
export function SpeakersLane({
  words,
  turns,
  labels,
  nameOf,
  suggestionOf,
  selection,
  onRetime,
  onMoveWords,
  onDraw,
  onEditWord,
  onContextMenu,
  field,
  onFieldDone,
  editable,
  onSeek,
  onBoundary,
  duration,
  laughter,
  waveform,
  header,
  clock,
  below,
}: Props) {
  const { selected, range, onRange, onSelectTurn, onSelectWord, onToggleWord, onSelectIds } = selection;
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
  /** Blocks being dragged freely: their ids, the shift so far and the row under the pointer (`null`: each keeps its own). */
  const [moving, setMoving] = useState<{ ids: string[]; dt: number; row: number | null } | null>(null);
  /** The span a draw would make. */
  const [drawing, setDrawing] = useState<(Span & { label: string }) | null>(null);
  /** A Shift+drag rectangle: seconds `a`..`b`, track px `y0`..`y1`. */
  const [marquee, setMarquee] = useState<{ a: number; b: number; y0: number; y1: number } | null>(null);
  /** The word the last press landed on. A double-click's own target is the track, which captured the pointer on the press. */
  const pressedWord = useRef<string | undefined>(undefined);
  const pct = (s: number) => `${(s / duration) * 100}%`;
  const rowOf = (label: string) => labels.indexOf(label);
  const layout = laneLayout(labels.length, { wave: waveform !== null });
  const height = layout.trackHeight;
  const step = tickStep(pxPerSecond || 1);
  // The visible stretch and a span either side, so a scroll shows ticks before the view catches up.
  const rulerTicks = span > 0 ? ticksBetween(viewStart - span, viewEnd + span, step, duration) : [];
  const tickText = (s: number) => formatDuration(s) + (step < 1 ? (s % 1).toFixed(1).slice(1) : "");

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
  /** While a block is dragged: the spans (and rows) its words would get, or `blocked` with no room. */
  const live = new Map<string, { start: number; end: number }>((retime ? planRetime(words, retime.id, retime.mode, retime.t, duration) : []).map((c) => [c.id, c]));
  const liveRow = new Map<string, number>();
  let blocked = false;
  if (moving) {
    const label = moving.row === null ? null : (labels[moving.row] ?? NEW_SPEAKER);
    const shift = planGroupMove(words, moving.ids, moving.dt, label, duration);
    blocked = shift === null;
    for (const u of words) {
      if (!moving.ids.includes(u.id)) continue;
      if (shift !== null) live.set(u.id, { start: u.start + shift, end: u.end + shift });
      if (moving.row !== null) liveRow.set(u.id, moving.row);
    }
  }

  const timeAt = (x: number) => {
    const r = trackRef.current?.getBoundingClientRect();
    return r && r.width > 0 ? Math.min(duration, Math.max(0, ((x - r.left) / r.width) * duration)) : 0;
  };
  const trackY = (y: number) => y - (trackRef.current?.getBoundingClientRect().top ?? 0);

  /** What the press hit. */
  type Hit = { t0: number; y0: number; word?: Word; handle?: RetimeMode; boundary?: number; turn?: number };
  const click = (fn: () => void): Drag => ({ move: () => {}, up: (ev, moved) => !moved && ev.type === "pointerup" && fn() });
  /** A click on empty space: clears the selection and seeks. */
  const clearAndSeek = (t: number) => {
    onRange(null);
    onSeek(t);
  };

  const selectTimeRange = ({ t0 }: Hit): Drag => ({
    move: (ev) => {
      const t = timeAt(ev.clientX);
      onRange({ a: Math.min(t0, t), b: Math.max(t0, t) });
    },
    up: (ev, moved) => !moved && ev.type === "pointerup" && clearAndSeek(t0),
  });
  // A drag from empty row space or a turn's background draws a word for the row's Speaker, clamped to
  // its free gap. Released under DRAW_MIN_S it is a click.
  const drawGesture = (h: Hit): Drag => {
    const zone = zoneAt(layout, h.y0);
    const label = zone.zone === "row" ? labels[zone.row] : undefined;
    const clicked = () => (h.turn !== undefined ? onSelectTurn(turns[h.turn]) : clearAndSeek(h.t0));
    if (!label || !editable) return click(clicked);
    const span = (ev: PointerEvent) => {
      const t = timeAt(ev.clientX);
      return Math.abs(t - h.t0) >= DRAW_MIN_S ? drawSpan(words, label, h.t0, t, duration) : null;
    };
    return {
      move: (ev) => {
        const sp = span(ev);
        setDrawing(sp ? { label, ...sp } : null);
      },
      up: (ev, moved) => {
        setDrawing(null);
        if (ev.type !== "pointerup") return;
        if (moved && Math.abs(timeAt(ev.clientX) - h.t0) >= DRAW_MIN_S) {
          const sp = span(ev);
          if (sp) onDraw(label, sp.start, sp.end);
          return;
        }
        clicked();
      },
    };
  };
  // A block's body moves it (with the selection it is in) in time and between rows.
  const moveGesture = (h: Hit): Drag => {
    const word = h.word as Word;
    if (!editable) return click(() => onSelectWord(word));
    const ids = selected.has(word.id) && selected.size > 1 ? [...selected] : [word.id];
    const at = (ev: PointerEvent) => {
      const row = rowAtY(layout, trackY(ev.clientY));
      return { ids, dt: timeAt(ev.clientX) - h.t0, row: row === rowOf(word.speaker) ? null : row };
    };
    return {
      move: (ev) => setMoving(at(ev)),
      up: (ev, moved) => {
        setMoving(null);
        if (ev.type !== "pointerup") return;
        if (!moved) return onSelectWord(word);
        const d = at(ev);
        onMoveWords(d.ids, d.dt, d.row);
      },
    };
  };
  // An edge handle retimes that edge: the dragged edge's new time, unclamped (planRetime clamps).
  const retimeGesture = (h: Hit): Drag => {
    const word = h.word as Word;
    const mode = h.handle as RetimeMode;
    if (!editable) return click(() => onSelectWord(word));
    const edgeAt = (ev: PointerEvent) => (mode === RETIME.END ? word.end : word.start) + timeAt(ev.clientX) - h.t0;
    return {
      move: (ev) => setRetime({ id: word.id, mode, t: edgeAt(ev) }),
      up: (ev, moved) => {
        setRetime(null);
        if (ev.type !== "pointerup") return;
        if (moved) onRetime(word.id, mode, edgeAt(ev));
        else onSelectWord(word);
      },
    };
  };
  const marqueeGesture = (h: Hit): Drag => {
    const rect = (ev: PointerEvent) => ({ a: h.t0, b: timeAt(ev.clientX), y0: h.y0, y1: trackY(ev.clientY) });
    return {
      move: (ev) => setMarquee(rect(ev)),
      up: (ev, moved) => {
        setMarquee(null);
        if (moved && ev.type === "pointerup") onSelectIds(wordsInRect(words, labels, layout, rect(ev)));
      },
    };
  };
  const boundaryGesture = (h: Hit): Drag => {
    const i = h.boundary as number;
    return {
      move: (ev) => setDrag({ i, t: timeAt(ev.clientX) }),
      up: (ev, moved) => {
        setDrag(null);
        if (moved && ev.type === "pointerup") onBoundary(turns[i], turns[i + 1], timeAt(ev.clientX));
      },
    };
  };
  const gestures: Record<Gesture, (h: Hit) => Drag> = {
    range: selectTimeRange,
    "row-empty": drawGesture,
    turn: drawGesture,
    word: moveGesture,
    handle: retimeGesture,
    toggle: (h) => click(() => onToggleWord(h.word as Word)),
    marquee: marqueeGesture,
    boundary: boundaryGesture,
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.currentTarget;
    const x0 = e.clientX;
    const yc = e.clientY;
    const el = e.target as HTMLElement;
    const boundary = el.dataset.boundary;
    const turn = el.closest<HTMLElement>("[data-turn]")?.dataset.turn;
    const wordId = el.closest<HTMLElement>("[data-word]")?.dataset.word;
    pressedWord.current = wordId;
    const word = wordId === undefined ? undefined : words.find((w) => w.id === wordId);
    const handle = word ? (el.dataset.handle as RetimeMode | undefined) : undefined;
    const y0 = trackY(yc);
    const kind = gestureFor({
      zone: zoneAt(layout, y0).zone,
      shift: e.shiftKey,
      boundary: boundary !== undefined,
      onWord: word !== undefined,
      handle: handle !== undefined,
      onTurn: turn !== undefined,
    });
    const g = gestures[kind]({
      t0: timeAt(x0),
      y0,
      word,
      handle,
      boundary: boundary === undefined ? undefined : Number(boundary),
      turn: turn === undefined ? undefined : Number(turn),
    });
    target.setPointerCapture(e.pointerId);
    let moved = false;
    const move = (ev: PointerEvent) => {
      if (Math.abs(ev.clientX - x0) > DRAG_PX || Math.abs(ev.clientY - yc) > DRAG_PX) moved = true;
      if (moved) g.move(ev);
    };
    const up = (ev: PointerEvent) => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      g.up(ev, moved);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  const onDoubleClick = () => {
    const id = pressedWord.current;
    if (id !== undefined && editable) onEditWord(id);
  };

  const onContextMenuAt = (e: ReactMouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    const y = trackY(e.clientY);
    const zone = zoneAt(layout, y);
    const wordId = (e.target as HTMLElement).closest<HTMLElement>("[data-word]")?.dataset.word;
    const word = wordId === undefined ? undefined : words.find((w) => w.id === wordId);
    const target = menuTargetFor({ zone: zone.zone, onWord: word !== undefined });
    if (!target) return;
    onContextMenu({ x: e.clientX, y: e.clientY, target, word, label: labels[rowAtY(layout, y)], t: timeAt(e.clientX) });
  };

  /** The block the floating field sits over: the word being edited, or the span being drawn (no text yet). */
  const fieldBlock = !field
    ? null
    : field.kind === "word"
      ? (words.find((u) => u.id === field.id) ?? null)
      : { id: "", text: "", start: field.start, end: field.end, speaker: field.label };
  /** A word drawn, not saved yet: while dragging, then under its field. */
  const draft = drawing ?? (field && field.kind !== "word" ? field : null);

  return (
    <div className={`sl ${pxPerSecond < FAR ? "is-far" : ""}`} aria-label="Speakers lane">
      <div className="sl-labels" style={{ height }}>
        <div className="sl-label sl-clock" style={{ height: RULER_H }}>{clock}</div>
        {labels.map((l, i) => {
          const suggestion = suggestionOf(l);
          if (header) return <div key={l} className="sl-label" style={{ height: ROW_H, "--c": speakerColor(l) } as CSSProperties}>{header(l, i)}</div>;
          return (
            <div key={l} className="sl-label" style={{ height: ROW_H }}>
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
        <div className="sl-label sl-add" style={{ height: ADD_H }}>{below}</div>
        {waveform && (
          <div className="sl-label faint" style={{ height: WAVE_H }}>
            Audio
          </div>
        )}
        <div className="sl-label faint" style={{ height: LAUGH_H }}>
          <Laugh size={11} aria-hidden /> Laughter
        </div>
      </div>
      <div className="sl-scroller" ref={scrollerRef} onScroll={onScroll}>
        <div className="sl-track" ref={trackRef} style={{ height, width: `${span > 0 ? (duration / span) * 100 : 100}%` }} onPointerDown={onPointerDown}
          onDoubleClick={onDoubleClick}
          onContextMenu={onContextMenuAt}
        >
          {rulerTicks.map((s) => (
            <div key={s} className="sl-tick" style={{ left: pct(s), height }}>
              <span>{tickText(s)}</span>
            </div>
          ))}
          {labels.map((l, i) => (
            <div key={l} className="sl-row" style={{ top: RULER_H + i * ROW_H, height: ROW_H }} />
          ))}
          <div className={`sl-row sl-add-row ${moving ? (moving.row === labels.length ? "is-over" : "is-ready") : ""}`} style={{ top: layout.rowsEnd, height: ADD_H }}>{moving && <span>Drop here for a new Speaker</span>}</div>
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
                height: ROW_H - 4,
                background: speakerColor(tu.speaker),
              }}
            />
          ))}
          {pxPerSecond < FAR && !moving && turns.map((tu, k) => (tu.end - tu.start) * pxPerSecond >= 26 && (
            <div key={`t${k}`} className="sl-turn-text" style={{ left: pct(tu.start), width: pct(tu.end - tu.start), top: layout.rowTop(rowOf(tu.speaker)) + 3 }}>
              {tu.words.map((x) => x.text).join(" ")}
            </div>
          ))}
          {words.map((raw) => {
            const span = live.get(raw.id);
            const w = span ? { ...raw, start: span.start, end: span.end } : raw;
            const row = liveRow.get(w.id) ?? rowOf(w.speaker);
            const lifted = moving?.ids.includes(w.id) === true;
            return (
              <WordBlock
                key={w.id}
                id={w.id}
                text={w.text}
                start={w.start}
                end={w.end}
                left={(w.start / duration) * 100}
                width={((w.end - w.start) / duration) * 100}
                top={layout.rowTop(row) + BLOCK_INSET}
                height={ROW_H - 2 * BLOCK_INSET}
                px={(w.end - w.start) * pxPerSecond}
                color={row < labels.length ? speakerColor(labels[row]) : NEW_SPEAKER_COLOR}
                unsure={w.unsure}
                added={w.added === true}
                selected={selected.has(w.id)}
                current={current.has(w.id)}
                retiming={retime?.id === w.id}
                moving={lifted}
                blocked={lifted && blocked}
              />
            );
          })}
          {waveform && <ClipWaveformRow tiles={waveform} top={layout.waveY} height={WAVE_H} duration={duration} />}
          {laughter.map((l, k) => (
            <div
              key={k}
              className="sl-laugh"
              title="Laughter (not editable)"
              style={{ left: pct(l.start), width: `max(2px, ${pct(l.end - l.start)})`, top: layout.laughY + 2, height: LAUGH_H - 4 }}
            />
          ))}
          {boundaries.map(({ i, a, b, at }) => {
            const ra = rowOf(a.speaker);
            const rb = rowOf(b.speaker);
            const dragging = drag?.i === i;
            const top = Math.min(ra, rb);
            // The line crosses the rows between the two Speakers, but only grips in their own rows
            // take the pointer, so it never covers another Speaker's words.
            return (
              <div
                key={`b${i}`}
                className={`sl-boundary ${dragging ? "dragging" : ""}`}
                title="Drag to move words across this turn boundary"
                style={{ left: pct(dragging ? drag.t : at), top: RULER_H + top * ROW_H + 3, height: (Math.abs(ra - rb) + 1) * ROW_H - 6 }}
              >
                {[ra, rb].map((r) => (
                  <span key={r} data-boundary={i} className="sl-boundary-grip" style={{ top: (r - top) * ROW_H, height: ROW_H - 6 }} />
                ))}
              </div>
            );
          })}
          {range && range.id === undefined && !range.ids && (
            <div className="sl-selection" style={{ left: pct(range.a), width: pct(range.b - range.a), top: RULER_H, height: height - RULER_H }} />
          )}
          {marquee && (
            <div
              className="sl-marquee"
              style={{
                left: pct(Math.min(marquee.a, marquee.b)),
                width: pct(Math.abs(marquee.b - marquee.a)),
                top: Math.min(marquee.y0, marquee.y1),
                height: Math.abs(marquee.y1 - marquee.y0),
              }}
            />
          )}
          {draft && (
            <div
              className="sl-draft"
              style={{
                left: pct(draft.start),
                width: `max(2px, ${pct(draft.end - draft.start)})`,
                top: layout.rowTop(rowOf(draft.label)) + BLOCK_INSET,
                height: ROW_H - 2 * BLOCK_INSET,
                background: speakerColor(draft.label),
              }}
            />
          )}
          {fieldBlock && field && (
            <div
              className="sl-field"
              onPointerDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onContextMenu={(e) => e.stopPropagation()}
              style={{ left: `min(${pct(fieldBlock.start)}, calc(100% - ${FIELD_W}px))`, top: Math.max(0, layout.rowTop(rowOf(fieldBlock.speaker)) + BLOCK_INSET - 26) }}
            >
              {/* A new element per target, so Tab onto the next word starts a fresh field. */}
              <WordField
                key={field.kind === "word" ? field.id : `${field.kind}:${field.label}:${field.start}`}
                text={fieldBlock.text}
                onDone={onFieldDone}
                label="Edit word on the lane"
                className="sl-field-input"
              />
            </div>
          )}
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
