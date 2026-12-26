import { useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { drawSpan, RETIME, wordsOnEdge, type Edge, type Span, type Turn, type Word } from "../../lib/correctionModel";
import { gestureFor, menuTargetFor, pxToTime, rowAtY, wordsInRect, zoneAt, type Gesture, type LaneZone, type MenuTarget, type SpeakerRows } from "../../lib/laneGeometry";
import { useClipLaneView } from "./laneView";
import type { ClipSelection } from "./useClipSelection";

/** A drag on empty row space shorter than this (seconds) is a click. */
const DRAW_MIN_S = 0.02;
/** The pointer must travel this far (px) before a press becomes a drag. */
const DRAG_PX = 3;

/** A right-click the tracks want a menu for: client `x`/`y`, what it landed on, the word under it, the row's Speaker and the time. */
export type LaneMenuRequest = { x: number; y: number; target: MenuTarget; word?: Word; label: string; t: number };

/** What the gestures lead to. */
export type TrackEdits = {
  /** An edge handle was dropped at `t` (unclamped): the `edge` of one word, or the outer one of the selected words `ids`, which stretch. */
  onRetime: (ids: string[], edge: Edge, t: number) => void;
  /** A block's body was dropped: words `ids` (the selection it is in) moved `dt` s (unclamped), to Speaker row `row` (one past the last: a new Speaker) or `null` to keep each Speaker. */
  onMoveWords: (ids: string[], dt: number, row: number | null) => void;
  /** A drag on empty space in Speaker `label`'s row drew `start`..`end` (clamped to its free gap). */
  onDraw: (label: string, start: number, end: number) => void;
  /** A double-click on word `id`: edit its text in the floating field. */
  onEditWord: (id: string) => void;
  /** A right-click on a word or on empty row space (the browser's own menu never opens on the tracks). */
  onContextMenu: (request: LaneMenuRequest) => void;
  onSeek: (t: number) => void;
  /** The line between neighbouring turns of two Speakers was dragged to second `at`. */
  onBoundary: (before: Turn, after: Turn, at: number) => void;
};

type Args = TrackEdits & {
  words: readonly Word[];
  turns: readonly Turn[];
  labels: readonly string[];
  rows: SpeakerRows;
  /** The element over the Speakers' rows: its top is where they start. Not there without a transcript. */
  rowsRef: RefObject<HTMLElement | null>;
  headWidth: number;
  selection: ClipSelection;
  /** Off: words cannot be moved, retimed, drawn or edited, only selected. */
  editable: boolean;
  /** 0: unknown, and nothing here does anything. */
  duration: number;
};

/** A pointer gesture once pressed: `move` runs once the pointer travelled past `DRAG_PX`, `up` on release (or a cancel). */
type Drag = { move: (ev: PointerEvent) => void; up: (ev: PointerEvent, moved: boolean) => void };

/** What the press hit. */
type Hit = { t0: number; y0: number; word?: Word; handle?: Edge; boundary?: number; turn?: number };

/**
 * The pointer over the clip editor's tracks, as handlers for their `TrackFrame`, and what a drag
 * under way would do. Routed by `gestureFor`:
 * - a block's body drags freely, in time and across rows (below the last: a new Speaker), with the
 *   selection it is in; a click selects the word and seeks; Shift+click toggles it; a double-click
 *   edits its text;
 * - a block's edge handle retimes that edge; the outer edge of a selection stretches it (`wordsOnEdge`);
 * - a drag on empty space in a row (or over a turn's background) draws a word (`drawSpan`), whose
 *   text field then opens; under 20 ms it is a click: a turn's background selects the turn, empty
 *   space clears the selection, and both seek;
 * - Shift+drag on the rows selects the blocks a rectangle touches;
 * - a drag on any other track or the ruler selects a time range, a click there seeks;
 * - a right-click on a block or on empty row space opens the menu (`onContextMenu`);
 * - the line between two consecutive turns of different Speakers that do not overlap moves words across it.
 *
 * Blocks carry `data-word` (and `data-handle` on their edges), turns `data-turn`, boundaries `data-boundary`.
 */
export function useTrackGestures(args: Args) {
  const { words, turns, labels, rows, rowsRef, headWidth, selection, editable, duration } = args;
  const { onRetime, onMoveWords, onDraw, onEditWord, onContextMenu, onSeek, onBoundary } = args;
  const { selected, onRange, onSelectTurn, onSelectWord, onToggleWord, onSelectIds } = selection;
  /** A boundary being dragged: its index and where it is now. */
  const [boundary, setBoundary] = useState<{ i: number; t: number } | null>(null);
  /** The edge of word `id` being dragged: the words it retimes, which edge and where it is now. */
  const [retime, setRetime] = useState<{ id: string; ids: string[]; edge: Edge; t: number } | null>(null);
  /** Blocks being dragged freely: their ids, the shift so far and the row under the pointer (`null`: each keeps its own). */
  const [moving, setMoving] = useState<{ ids: string[]; dt: number; row: number | null } | null>(null);
  /** The span a draw would make. */
  const [drawing, setDrawing] = useState<(Span & { label: string }) | null>(null);
  /** A Shift+drag rectangle: seconds `a`..`b`, `y0`..`y1` px from the first row's top. */
  const [marquee, setMarquee] = useState<{ a: number; b: number; y0: number; y1: number } | null>(null);
  /** The word the last press landed on. A double-click's own target is the frame, which captured the pointer on the press. */
  const pressedWord = useRef<string | undefined>(undefined);
  /** The frame's element, from the last press or right-click. */
  const frame = useRef<HTMLElement | null>(null);

  const rowOf = (label: string) => labels.indexOf(label);
  // Read when asked: the view can move under a drag.
  const laneX = (clientX: number) => clientX - (frame.current?.getBoundingClientRect().left ?? 0) - headWidth;
  const timeAt = (clientX: number) => {
    const { start, end, width } = useClipLaneView.getState();
    return Math.min(duration, Math.max(0, pxToTime({ start, end }, Math.max(1, width), laneX(clientX))));
  };
  const rowsY = (clientY: number) => clientY - (rowsRef.current?.getBoundingClientRect().top ?? Infinity);
  /** On the lanes: not on a header or the scrollbar, and with something to point at. */
  const onLanes = (clientX: number) => {
    const x = laneX(clientX);
    return duration > 0 && x >= 0 && x < useClipLaneView.getState().width;
  };
  /** Scrolled, the rows go on behind the ruler. */
  const zone = (target: Element, clientY: number): LaneZone => (target.closest(".track-ruler") ? "time" : zoneAt(rows, rowsY(clientY)));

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
    const label = labels[rowAtY(rows, h.y0)] as string | undefined;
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
      const row = rowAtY(rows, rowsY(ev.clientY));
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
  // An edge handle retimes that edge, with the selection when it is its outer one: the dragged edge's
  // new time, unclamped (planStretch clamps).
  const retimeGesture = (h: Hit): Drag => {
    const word = h.word as Word;
    const edge = h.handle as Edge;
    if (!editable) return click(() => onSelectWord(word));
    const ids = wordsOnEdge(words, [...selected], word.id, edge);
    const edgeAt = (ev: PointerEvent) => (edge === RETIME.END ? word.end : word.start) + timeAt(ev.clientX) - h.t0;
    return {
      move: (ev) => setRetime({ id: word.id, ids, edge, t: edgeAt(ev) }),
      up: (ev, moved) => {
        setRetime(null);
        if (ev.type !== "pointerup") return;
        if (moved) onRetime(ids, edge, edgeAt(ev));
        else onSelectWord(word);
      },
    };
  };
  const marqueeGesture = (h: Hit): Drag => {
    const rect = (ev: PointerEvent) => ({ a: h.t0, b: timeAt(ev.clientX), y0: h.y0, y1: rowsY(ev.clientY) });
    return {
      move: (ev) => setMarquee(rect(ev)),
      up: (ev, moved) => {
        setMarquee(null);
        if (moved && ev.type === "pointerup") onSelectIds(wordsInRect(words, labels, rows, rect(ev)));
      },
    };
  };
  const boundaryGesture = (h: Hit): Drag => {
    const i = h.boundary as number;
    return {
      move: (ev) => setBoundary({ i, t: timeAt(ev.clientX) }),
      up: (ev, moved) => {
        setBoundary(null);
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
  const wordAt = (target: Element) => {
    const id = target.closest<HTMLElement>("[data-word]")?.dataset.word;
    return id === undefined ? undefined : words.find((w) => w.id === id);
  };

  /** A header's open menu is drawn outside the frame, yet React passes its events on to here. */
  const isInFrame = (e: ReactMouseEvent<HTMLElement>) => e.currentTarget.contains(e.target as Node);

  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (!isInFrame(e)) return;
    const target = e.currentTarget;
    frame.current = target;
    pressedWord.current = undefined;
    if (e.button !== 0 || !onLanes(e.clientX)) return;
    const x0 = e.clientX;
    const yc = e.clientY;
    const el = e.target as HTMLElement;
    const edge = el.dataset.boundary;
    const turn = el.closest<HTMLElement>("[data-turn]")?.dataset.turn;
    const word = wordAt(el);
    pressedWord.current = word?.id;
    const handle = word ? (el.dataset.handle as Edge | undefined) : undefined;
    const kind = gestureFor({
      zone: zone(el, yc),
      shift: e.shiftKey,
      boundary: edge !== undefined,
      onWord: word !== undefined,
      handle: handle !== undefined,
      onTurn: turn !== undefined,
    });
    const g = gestures[kind]({
      t0: timeAt(x0),
      y0: rowsY(yc),
      word,
      handle,
      boundary: edge === undefined ? undefined : Number(edge),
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

  const onDoubleClick = (e: ReactMouseEvent<HTMLElement>) => {
    const id = pressedWord.current;
    if (isInFrame(e) && id !== undefined && editable) onEditWord(id);
  };

  const onMenu = (e: ReactMouseEvent<HTMLElement>) => {
    if (!isInFrame(e)) return;
    frame.current = e.currentTarget;
    if (!onLanes(e.clientX)) return;
    e.preventDefault();
    const el = e.target as HTMLElement;
    const word = wordAt(el);
    const target = menuTargetFor({ zone: zone(el, e.clientY), onWord: word !== undefined });
    if (!target) return;
    onContextMenu({ x: e.clientX, y: e.clientY, target, word, label: labels[rowAtY(rows, rowsY(e.clientY))], t: timeAt(e.clientX) });
  };

  return { handlers: { onPointerDown, onDoubleClick, onContextMenu: onMenu }, boundary, retime, moving, drawing, marquee };
}
