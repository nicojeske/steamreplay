import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Gap, Marker, Spike } from "../../bindings";
import { clippedText } from "../../lib/clipped";
import { formatTimecode } from "../../lib/format";
import { markerName } from "../../lib/markers";
import { segmentBoxes, tickStep } from "../../lib/laneGeometry";
import { useHoverFrame } from "../../lib/hoverFrames";
import type { WaveformTiles } from "../../lib/waveform";
import type { ClippedMoments } from "../../state/clippedMoments";
import { selectionSegments } from "../../state/cutting";
import { dragNewSelection, useHighlights } from "../../state/highlights";
import { onThemeChange } from "../../state/ui";
import { selectMoment, useView, zoomToRange } from "../../state/view";

type Props = {
  /** Session id, for the hover frames. */
  id: string;
  tiles: WaveformTiles;
  spikes: Spike[];
  /** Which of `spikes` are clipped, and by what. */
  clipped: ClippedMoments;
  markers: Marker[];
  gaps: Gap[];
  /** Chunk length: the export cuts on these boundaries. */
  segS: number;
};

const OVERVIEW_H = 36;
const RULER_H = 22;
const FLAGS_H = 16;
const MAIN_TOP = OVERVIEW_H + RULER_H + FLAGS_H;
/** The waveform gets the rest of the panel's height, but at least this much. */
const MIN_MAIN_H = 60;
/** Least room between ruler labels. */
const MIN_TICK_PX = 90;
const DRAG_THRESHOLD_PX = 3;
/** How close the pointer must be to a selection edge to grab it. */
const EDGE_GRAB_PX = 5;
/** How strong the band of a moment is. A clipped one is fainter, but the selected one always stands out. */
const BAND_ALPHA = { plain: 0.16, selected: 0.32, clipped: 0.08, clippedSelected: 0.24 };

type Colors = Record<"wave" | "rms" | "muted" | "border" | "spike" | "playhead" | "playheadEdge" | "warn" | "marker" | "windowWash" | "selection", string>;

function readColors(el: Element): Colors {
  const cs = getComputedStyle(el);
  const v = (name: string) => cs.getPropertyValue(name).trim();
  return {
    wave: v("--wave"),
    rms: v("--wave-rms"),
    muted: v("--muted"),
    border: v("--border"),
    spike: v("--spike"),
    playhead: v("--playhead"),
    playheadEdge: v("--playhead-edge"),
    warn: v("--warn"),
    marker: v("--marker"),
    windowWash: v("--window-wash"),
    selection: v("--selection"),
  };
}

const markerColor = (kind: string, c: Colors): string => (kind === "error" ? c.warn : c.marker);

/** The pointer over the timeline: the time under it, the marker or spike text, if any, and the clips of a clipped spike. */
type Hover = { x: number; y: number; t: number; text: string | null; clips?: readonly string[] | null } | null;

type Drag =
  | { kind: "main"; startX: number; startView: [number, number]; moved: boolean }
  | { kind: "overview"; grabOffsetS: number }
  /** Moves one end of the selection; `anchorS` is the fixed end. `drawn` for a new selection (Shift+drag), not a dragged edge. */
  | { kind: "select"; anchorS: number; drawn?: boolean };

export function Timeline({ id, tiles, spikes, clipped, markers, gaps, segS }: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(MAIN_TOP + 150);
  const [hover, setHover] = useState<Hover>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const hoverFrame = useHoverFrame(id, hover?.t ?? null, segS);
  const drag = useRef<Drag | null>(null);
  const frame = useRef(0);
  // Kept in refs so the draw function and native listeners always see current values.
  const props = useRef({ tiles, spikes, clipped, markers, gaps, segS, width, height });
  useEffect(() => {
    props.current = { tiles, spikes, clipped, markers, gaps, segS, width, height };
  });

  // --- drawing -------------------------------------------------------------------------------

  const draw = useRef(() => {});
  useEffect(() => {
    draw.current = () => {
      const canvas = canvasRef.current;
      const { tiles, spikes, clipped, markers, gaps, width: w, height } = props.current;
      if (!canvas || w === 0) return;
      const HEIGHT = Math.max(height, MAIN_TOP + MIN_MAIN_H);
      const MAIN_H = HEIGHT - MAIN_TOP;
      const dpr = window.devicePixelRatio || 1;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(HEIGHT * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(HEIGHT * dpr);
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const c = readColors(canvas);
      const { durationS, viewStartS, viewEndS, playheadS, selectedSpike, inS, outS, cutFromS } = useView.getState();
      // What the selection plays and exports; the stretches cut out of it lie between.
      const segments = selectionSegments() ?? [];
      ctx.clearRect(0, 0, w, HEIGHT);
      if (durationS <= 0) return;

      const span = viewEndS - viewStartS;
      const toX = (t: number) => ((t - viewStartS) / span) * w;
      const ovX = (t: number) => (t / durationS) * w;

      // Overview strip: the whole session at the top level.
      drawWave(ctx, tiles, tiles.topLevel, 0, durationS, w, 2, OVERVIEW_H - 4, c, false);
      ctx.fillStyle = c.spike;
      for (const s of spikes) ctx.fillRect(ovX(s.startS), 0, Math.max(1, ovX(s.endS) - ovX(s.startS)), 3);
      ctx.fillStyle = c.selection;
      for (const { x, w } of segmentBoxes(segments, ovX, 2)) ctx.fillRect(x, OVERVIEW_H - 4, w, 3);
      const vx0 = ovX(viewStartS);
      const vx1 = Math.max(vx0 + 2, ovX(viewEndS));
      ctx.fillStyle = c.windowWash;
      ctx.fillRect(vx0, 0, vx1 - vx0, OVERVIEW_H);
      ctx.strokeStyle = c.muted;
      ctx.lineWidth = 1;
      ctx.strokeRect(vx0 + 0.5, 0.5, vx1 - vx0 - 1, OVERVIEW_H - 1);
      const ovPlayhead = Math.round(ovX(playheadS));
      ctx.fillStyle = c.playheadEdge;
      ctx.fillRect(ovPlayhead - 1, 0, 3, OVERVIEW_H);
      ctx.fillStyle = c.playhead;
      ctx.fillRect(ovPlayhead, 0, 1, OVERVIEW_H);
      ctx.fillStyle = c.border;
      ctx.fillRect(0, OVERVIEW_H - 1, w, 1);

      // Ruler.
      const pxPerS = w / span;
      const step = tickStep(pxPerS, MIN_TICK_PX);
      const decimals = step < 1 ? 1 : 0;
      ctx.font = `11.5px ${getComputedStyle(canvas).fontFamily}`;
      ctx.textBaseline = "middle";
      ctx.fillStyle = c.muted;
      for (let t = Math.ceil(viewStartS / step) * step; t <= viewEndS; t += step) {
        const x = Math.round(toX(t)) + 0.5;
        ctx.fillRect(x - 0.5, OVERVIEW_H + RULER_H - 6, 1, 6);
        ctx.fillText(formatTimecode(t, decimals), x + 3, OVERVIEW_H + RULER_H / 2 - 1);
      }
      ctx.fillStyle = c.border;
      ctx.fillRect(0, OVERVIEW_H + RULER_H - 1, w, 1);

      // Gaps (hatched).
      ctx.save();
      ctx.strokeStyle = c.muted;
      ctx.globalAlpha = 0.5;
      for (const g of gaps) {
        const x0 = toX(g.startS);
        const x1 = toX(g.endS);
        if (x1 < 0 || x0 > w) continue;
        ctx.save();
        ctx.beginPath();
        ctx.rect(x0, MAIN_TOP, x1 - x0, MAIN_H);
        ctx.clip();
        ctx.beginPath();
        for (let x = x0 - MAIN_H; x < x1; x += 7) {
          ctx.moveTo(x, MAIN_TOP + MAIN_H);
          ctx.lineTo(x + MAIN_H, MAIN_TOP);
        }
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();

      // Selection: a band per segment, with a line across what is cut out between them, and solid
      // in/out edges.
      if (inS !== null && outS !== null) {
        const top = OVERVIEW_H + RULER_H;
        const h = FLAGS_H + MAIN_H;
        ctx.save();
        ctx.fillStyle = c.selection;
        ctx.globalAlpha = 0.2;
        const bands = segmentBoxes(segments, toX, 1);
        for (const { x, w } of bands) ctx.fillRect(x, top, w, h);
        ctx.globalAlpha = 1;
        ctx.fillRect(toX(inS), top + 2, toX(outS) - toX(inS), 1);
        // Where a cut starts and ends.
        ctx.globalAlpha = 0.7;
        for (const { x, w } of bands) for (const edge of [x, x + w]) ctx.fillRect(Math.round(edge), top, 1, h);
        ctx.globalAlpha = 1;
        for (const t of [inS, outS]) ctx.fillRect(Math.round(toX(t)) - 1, top, 2, h);
        ctx.restore();
      }

      // A half-made cut: shaded from the marked end, which has a flag, to the playhead.
      if (cutFromS !== null) {
        const top = OVERVIEW_H + RULER_H;
        const x = toX(cutFromS);
        ctx.fillStyle = c.warn;
        ctx.globalAlpha = 0.35;
        ctx.fillRect(Math.min(x, toX(playheadS)), top, Math.abs(toX(playheadS) - x), FLAGS_H + MAIN_H);
        ctx.globalAlpha = 1;
        ctx.fillRect(Math.round(x) - 1, top, 2, FLAGS_H + MAIN_H);
        ctx.fillRect(Math.round(x) - 4, top, 8, 8);
      }

      // Spike bands with rank labels.
      ctx.textBaseline = "top";
      spikes.forEach((s, i) => {
        const x0 = toX(s.startS);
        const x1 = toX(s.endS);
        if (x1 < 0 || x0 > w) return;
        const isClipped = !!clipped[i];
        if (i === selectedSpike) ctx.globalAlpha = isClipped ? BAND_ALPHA.clippedSelected : BAND_ALPHA.selected;
        else ctx.globalAlpha = isClipped ? BAND_ALPHA.clipped : BAND_ALPHA.plain;
        ctx.fillStyle = c.spike;
        ctx.fillRect(x0, MAIN_TOP, Math.max(1, x1 - x0), MAIN_H);
        ctx.globalAlpha = 1;
        const numbered = x1 - x0 > 16 || i < 20;
        // A clipped band is faint, so it says why: a narrow one of a later rank with the check alone,
        // which fits where the number would run into its neighbours'.
        if (numbered || isClipped) {
          ctx.fillStyle = c.spike;
          const label = numbered ? `${isClipped ? "✓ " : ""}#${i + 1}` : "✓";
          ctx.fillText(label, Math.max(x0, 0) + (numbered ? 3 : 0), MAIN_TOP + 3);
        }
      });

      // Waveform.
      const level = tiles.pickLevel(span / w);
      drawWave(ctx, tiles, level, viewStartS, viewEndS, w, MAIN_TOP + 4, MAIN_H - 8, c, true);

      // Markers.
      for (const m of markers) {
        const x = Math.round(toX(m.videoTimeS)) + 0.5;
        if (x < -10 || x > w + 10) continue;
        const color = markerColor(m.kind, c);
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(x, OVERVIEW_H + RULER_H);
        ctx.lineTo(x, MAIN_TOP + MAIN_H);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x, OVERVIEW_H + RULER_H + 1);
        ctx.lineTo(x + 10, OVERVIEW_H + RULER_H + 5);
        ctx.lineTo(x, OVERVIEW_H + RULER_H + 10);
        ctx.fill();
        ctx.fillRect(Math.round(ovX(m.videoTimeS)), OVERVIEW_H - 8, 2, 8);
      }

      // Playhead.
      const px = toX(playheadS);
      if (px >= 0 && px <= w) {
        ctx.fillStyle = c.playheadEdge;
        ctx.fillRect(Math.round(px) - 2, OVERVIEW_H + RULER_H, 4, FLAGS_H + MAIN_H);
        ctx.fillStyle = c.playhead;
        ctx.fillRect(Math.round(px) - 1, OVERVIEW_H + RULER_H, 2, FLAGS_H + MAIN_H);
      }
    };
  }, []);

  const schedule = useRef(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      draw.current();
    });
  });

  useEffect(() => {
    schedule.current();
  }, [tiles, spikes, clipped, markers, gaps, segS, width, height]);

  useEffect(() => {
    const redraw = schedule.current;
    const unsubscribeTiles = tiles.subscribe(redraw);
    const unsubscribeView = useView.subscribe(redraw);
    // Whether a suggestion owns the selection, and its segments; not on every progress tick of an approval.
    const unsubscribeHighlights = useHighlights.subscribe((s, prev) => {
      if (s.selectedId !== prev.selectedId || s.state !== prev.state || s.draft !== prev.draft) redraw();
    });
    const unsubscribeTheme = onThemeChange(redraw);
    return () => {
      unsubscribeTiles();
      unsubscribeView();
      unsubscribeHighlights();
      unsubscribeTheme();
    };
  }, [tiles]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      setWidth(Math.floor(entry.contentRect.width));
      setHeight(Math.floor(entry.contentRect.height));
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, []);

  // --- interaction ---------------------------------------------------------------------------

  const timeAtX = (x: number) => {
    const { viewStartS, viewEndS } = useView.getState();
    return viewStartS + (x / Math.max(1, props.current.width)) * (viewEndS - viewStartS);
  };
  const localX = (e: { clientX: number }) => e.clientX - (canvasRef.current?.getBoundingClientRect().left ?? 0);
  const localY = (e: { clientY: number }) => e.clientY - (canvasRef.current?.getBoundingClientRect().top ?? 0);

  // Wheel must be a non-passive native listener to prevent page scrolling.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setHover(null);
      const { viewStartS, viewEndS, setView } = useView.getState();
      const w = Math.max(1, props.current.width);
      const span = viewEndS - viewStartS;
      const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const d = (e.shiftKey ? delta || e.deltaX : e.deltaX) * (span / w);
        useView.getState().setFollow(false);
        setView(viewStartS + d, viewEndS + d);
        return;
      }
      const x = e.clientX - canvas.getBoundingClientRect().left;
      const anchor = viewStartS + (x / w) * span;
      const factor = Math.exp(delta * 0.0015);
      const newSpan = span * factor;
      const start = anchor - (x / w) * newSpan;
      setView(start, start + newSpan);
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, []);

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const { viewStartS, viewEndS, durationS, setView } = useView.getState();
    if (localY(e) < OVERVIEW_H) {
      useView.getState().setFollow(false);
      const t = (localX(e) / Math.max(1, props.current.width)) * durationS;
      if (t < viewStartS || t > viewEndS) {
        const half = (viewEndS - viewStartS) / 2;
        setView(t - half, t + half);
        drag.current = { kind: "overview", grabOffsetS: half };
      } else {
        drag.current = { kind: "overview", grabOffsetS: t - viewStartS };
      }
      return;
    }
    const edge = edgeAt(localX(e), localY(e));
    if (edge !== null) {
      const { inS, outS } = useView.getState();
      drag.current = { kind: "select", anchorS: edge === "in" ? (outS ?? 0) : (inS ?? 0) };
      return;
    }
    if (e.shiftKey) {
      const t = timeAtX(localX(e));
      drag.current = { kind: "select", anchorS: t, drawn: true };
      useView.getState().setSelection(t, t);
      return;
    }
    drag.current = { kind: "main", startX: localX(e), startView: [viewStartS, viewEndS], moved: false };
  };

  /** The selection edge under the pointer, if any (main area only). */
  const edgeAt = (x: number, y: number): "in" | "out" | null => {
    const { inS, outS, viewStartS, viewEndS } = useView.getState();
    if (inS === null || outS === null || y < OVERVIEW_H + RULER_H) return null;
    const toX = (t: number) => ((t - viewStartS) / (viewEndS - viewStartS)) * props.current.width;
    const dIn = Math.abs(toX(inS) - x);
    const dOut = Math.abs(toX(outS) - x);
    if (Math.min(dIn, dOut) > EDGE_GRAB_PX) return null;
    return dIn <= dOut ? "in" : "out";
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    const x = localX(e);
    const w = Math.max(1, props.current.width);
    const { durationS, setView, viewStartS, viewEndS } = useView.getState();
    if (d?.kind === "overview") {
      setHover(null);
      const t = (x / w) * durationS;
      const span = viewEndS - viewStartS;
      setView(t - d.grabOffsetS, t - d.grabOffsetS + span);
      return;
    }
    if (d?.kind === "select") {
      // The frame at the moving edge, to place it precisely.
      const t = timeAtX(x);
      if (d.drawn) dragNewSelection(d.anchorS, t);
      else useView.getState().dragSelection(d.anchorS, t);
      setHover({ x, y: localY(e), t: Math.min(Math.max(0, t), durationS), text: null });
      return;
    }
    if (d?.kind === "main") {
      if (Math.abs(x - d.startX) > DRAG_THRESHOLD_PX) {
        if (!d.moved) useView.getState().setFollow(false);
        d.moved = true;
      }
      if (d.moved) {
        setHover(null);
        const [s0, s1] = d.startView;
        const dt = ((d.startX - x) / w) * (s1 - s0);
        setView(s0 + dt, s1 + dt);
      }
      return;
    }
    // Hover: the frame under the pointer, selection edges, marker flags and spike bands.
    const y = localY(e);
    e.currentTarget.style.cursor = edgeAt(x, y) !== null ? "ew-resize" : "";
    const hoverT = y < OVERVIEW_H ? (x / w) * durationS : timeAtX(x);
    let text: string | null = null;
    let clips: readonly string[] | null = null;
    if (y >= OVERVIEW_H + RULER_H) {
      const t = hoverT;
      const pxS = (viewEndS - viewStartS) / w;
      const m = props.current.markers.find((mk) => Math.abs(mk.videoTimeS - t) <= 5 * pxS);
      if (m) {
        text = `${markerName(m)} · ${formatTimecode(m.videoTimeS, 1)}`;
      } else {
        const i = props.current.spikes.findIndex((s) => t >= s.startS && t <= s.endS);
        if (i >= 0) {
          const s = props.current.spikes[i];
          text = `#${i + 1} · ${formatTimecode(s.startS)} · ${(s.endS - s.startS).toFixed(1)} s · score ${s.score.toFixed(1)}`;
          clips = props.current.clipped[i] ?? null;
        }
      }
    }
    setHover(durationS > 0 ? { x, y, t: Math.min(Math.max(0, hoverT), durationS), text, clips } : null);
  };

  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    drag.current = null;
    if (d?.kind === "main" && !d.moved) useView.getState().seek(timeAtX(localX(e)));
    if (d?.kind === "select") {
      // A Shift+click without dragging leaves an empty selection behind.
      const { inS, outS, clearSelection } = useView.getState();
      if (inS !== null && outS !== null && outS - inS < 0.05) clearSelection();
    }
  };

  /**
   * Puts the hover card above the pointer (below it near the top), centred and inside the timeline's
   * width. Below the pointer it may hang over the lanes, but not past the bottom of the window.
   */
  const placeCard = () => {
    const card = cardRef.current;
    const wrap = wrapRef.current;
    if (!card || !wrap || !hover) return;
    const { offsetWidth: cw, offsetHeight: ch } = card;
    const left = Math.min(Math.max(4, hover.x - cw / 2), Math.max(4, width - cw - 4));
    const room = window.innerHeight - wrap.getBoundingClientRect().top - 4;
    const top = hover.y - ch - 12 >= 4 ? hover.y - ch - 12 : Math.max(4, Math.min(hover.y + 16, room - ch));
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
  };
  useLayoutEffect(placeCard);

  const onDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (localY(e) < OVERVIEW_H) return;
    const t = timeAtX(localX(e));
    const i = props.current.spikes.findIndex((s) => t >= s.startS && t <= s.endS);
    if (i < 0) return;
    const s = props.current.spikes[i];
    selectMoment(i);
    zoomToRange(s.startS, s.endS);
  };

  return (
    // The card sits outside `.timeline`, which clips the canvas to its rounded border: it must
    // not clip the card, which can hang over the lanes below.
    <div className="timeline-area">
      <div className="timeline" ref={wrapRef}>
        <canvas
          ref={canvasRef}
          style={{ width: `${width}px`, height: `${Math.max(height, MAIN_TOP + MIN_MAIN_H)}px` }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => (drag.current = null)}
          onPointerLeave={() => setHover(null)}
          onDoubleClick={onDoubleClick}
        />
      </div>
      {hover && (
        <div className="timeline-frame" ref={cardRef}>
          {hoverFrame && <img src={hoverFrame.src} alt="" className={hoverFrame.exact ? undefined : "stale"} onLoad={placeCard} />}
          <div className="timeline-frame-text">
            <span className="num">{formatTimecode(hover.t, 1)}</span>
            {hover.text && <span className="truncate">{hover.text}</span>}
          </div>
          {hover.clips && <div className="timeline-frame-clips">{clippedText(hover.clips)}</div>}
        </div>
      )}
    </div>
  );
}

/** Min/max bars per pixel column, with the RMS as a darker inner fill. */
function drawWave(
  ctx: CanvasRenderingContext2D,
  tiles: WaveformTiles,
  level: number,
  t0: number,
  t1: number,
  w: number,
  top: number,
  h: number,
  c: Colors,
  withRms: boolean,
) {
  const mid = top + h / 2;
  const half = h / 2;
  const secPerPx = (t1 - t0) / w;
  ctx.fillStyle = c.wave;
  const rms: [number, number][] = [];
  for (let x = 0; x < w; x++) {
    const s = tiles.summarize(level, t0 + x * secPerPx, t0 + (x + 1) * secPerPx);
    if (!s) continue;
    const yMax = mid - Math.min(1, s.max) * half;
    const yMin = mid - Math.max(-1, s.min) * half;
    ctx.fillRect(x, yMax, 1, Math.max(1, yMin - yMax));
    if (withRms) rms.push([x, Math.min(1, s.rms) * half]);
  }
  if (withRms) {
    ctx.fillStyle = c.rms;
    for (const [x, r] of rms) ctx.fillRect(x, mid - r, 1, Math.max(1, 2 * r));
  }
}
