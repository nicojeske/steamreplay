import { useRef, type MouseEvent, type PointerEvent } from "react";
import { RULER_H, pxToTime, timeToPx, type LaneView, type WheelIntent } from "../../lib/laneGeometry";
import { dragNewSelection } from "../../state/highlights";
import { useView, zoomAt } from "../../state/view";
import { HEAD_W } from "../tracks/TrackFrame";
import { setTimelineHover } from "./timelineHover";

const DRAG_THRESHOLD_PX = 3;
/** How close the pointer must be to a selection edge to grab it. */
const EDGE_GRAB_PX = 5;
/** A selection shorter than this is a Shift+click without a drag. */
const MIN_SELECTION_S = 0.05;

type Drag =
  | { kind: "pan"; startX: number; startView: LaneView }
  /** Moves one end of the selection; `anchorS` is the fixed end. `drawn` for a new selection (Shift+drag), not a dragged edge. */
  | { kind: "select"; anchorS: number; drawn: boolean };

/** What the click after a press means: nothing on a header, a seek on a lane; on a selection edge only an item takes it, and after a drag nothing does. */
type Press = "header" | "lane" | "edge" | "dragged";

const currentView = (): LaneView => {
  const { viewStartS, viewEndS } = useView.getState();
  return { start: viewStartS, end: viewEndS };
};

/** Pans by hand, which ends following. */
export function panTimeline({ start, end }: LaneView) {
  useView.getState().setFollow(false);
  useView.getState().setView(start, end);
}

/**
 * The pointer and the wheel over the recording's tracks, as handlers for a `TrackFrame` with lanes
 * `width` px wide. A drag pans, a drag from an end of the selection moves it, Shift+drag selects, a
 * click seeks, and the wheel zooms or pans, whatever track or item is under the pointer.
 *
 * An item on a track takes its own `onClick` and calls `preventDefault`, or the click also seeks; it
 * gets no click after a drag. Its `data-tip` shows in the hover card.
 */
export function useTimelineGestures(width: number) {
  const drag = useRef<Drag | null>(null);
  const press = useRef<Press>("header");

  /** The pointer in px from the lanes' left edge and from the ruler's top. */
  const at = (e: MouseEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - box.left - HEAD_W, y: e.clientY - box.top };
  };
  const onLanes = (x: number) => x >= 0 && x < width;
  const timeAt = (x: number) => pxToTime(currentView(), Math.max(1, width), x);
  const clamped = (t: number) => Math.min(Math.max(0, t), useView.getState().durationS);

  /** The end of the selection at the pointer, if any; not on the ruler. */
  const edgeAt = ({ x, y }: { x: number; y: number }): "in" | "out" | null => {
    const { inS, outS } = useView.getState();
    if (inS === null || outS === null || y < RULER_H) return null;
    const [dIn, dOut] = [inS, outS].map((t) => Math.abs(timeToPx(currentView(), width, t) - x));
    if (Math.min(dIn, dOut) > EDGE_GRAB_PX) return null;
    return dIn <= dOut ? "in" : "out";
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    drag.current = null;
    press.current = "header";
    const p = at(e);
    if (e.button !== 0 || !onLanes(p.x)) return;
    const { inS, outS, setSelection, grabEnd } = useView.getState();
    const edge = edgeAt(p);
    if (edge) {
      press.current = "edge";
      drag.current = { kind: "select", anchorS: (edge === "in" ? outS : inS) ?? 0, drawn: false };
      grabEnd();
    } else if (e.shiftKey) {
      press.current = "dragged";
      const t = timeAt(p.x);
      drag.current = { kind: "select", anchorS: t, drawn: true };
      setSelection(t, t);
    } else {
      press.current = "lane";
      drag.current = { kind: "pan", startX: p.x, startView: currentView() };
    }
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    // Released where this element didn't hear of it.
    if (e.buttons === 0) drag.current = null;
    const d = drag.current;
    const p = at(e);
    if (d) {
      if (d.kind === "pan" && press.current !== "dragged" && Math.abs(p.x - d.startX) <= DRAG_THRESHOLD_PX) return;
      press.current = "dragged";
      // Only now: a captured pointer would keep the click from the item under it.
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.setPointerCapture(e.pointerId);
      if (d.kind === "pan") {
        setTimelineHover(null);
        const by = ((d.startX - p.x) / Math.max(1, width)) * (d.startView.end - d.startView.start);
        panTimeline({ start: d.startView.start + by, end: d.startView.end + by });
        return;
      }
      const t = timeAt(p.x);
      if (d.drawn) dragNewSelection(d.anchorS, t);
      else useView.getState().dragSelection(d.anchorS, t);
      // The frame at the moving end, to place it precisely.
      setTimelineHover({ x: e.clientX, y: e.clientY, t: clamped(t), tip: null });
      return;
    }
    e.currentTarget.classList.toggle("on-edge", onLanes(p.x) && edgeAt(p) !== null);
    if (!onLanes(p.x)) {
      setTimelineHover(null);
      return;
    }
    const tip = (e.target as Element).closest<HTMLElement>("[data-tip]")?.dataset.tip ?? null;
    setTimelineHover({ x: e.clientX, y: e.clientY, t: clamped(timeAt(p.x)), tip });
  };

  const onPointerUp = () => {
    const d = drag.current;
    drag.current = null;
    if (d?.kind !== "select") return;
    const { inS, outS, clearSelection } = useView.getState();
    if (inS !== null && outS !== null && outS - inS < MIN_SELECTION_S) clearSelection();
  };

  /** A click by Enter on a focused button comes without a press: its `detail` is 0. */
  const onClickCapture = (e: MouseEvent<HTMLDivElement>) => {
    if (e.detail > 0 && press.current === "dragged") e.stopPropagation();
  };
  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    if (e.detail > 0 && press.current === "lane" && !e.defaultPrevented) useView.getState().seek(timeAt(at(e).x));
  };

  const onWheel = (intent: WheelIntent, x: number) => {
    setTimelineHover(null);
    const { start, end } = currentView();
    if ("zoom" in intent) {
      zoomAt(intent.zoom, timeAt(x));
      return;
    }
    const by = (intent.pan / Math.max(1, width)) * (end - start);
    panTimeline({ start: start + by, end: end + by });
  };

  return {
    onWheel,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel: () => {
      drag.current = null;
      press.current = "dragged";
    },
    onPointerLeave: () => setTimelineHover(null),
    onClickCapture,
    onClick,
  };
}
