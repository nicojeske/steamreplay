// PROTOTYPE (#140), throwaway. What every variant needs: time to px, pan/zoom/select, the waveform, the hover card.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BookOpen, ChevronLeft, ChevronRight, CircleDot, Flag, Flame, Laugh, Skull, TriangleAlert, Trophy, type LucideIcon } from "lucide-react";
import type { Gap, Gag, HighlightRecord, Marker, Segment, SessionDetail, Spike } from "../../../bindings";
import { gapsBetween } from "../../../lib/cuts";
import { laneMarks, type LaneMark } from "../../../lib/exportMarks";
import { formatTimecode } from "../../../lib/format";
import { highlightedGag } from "../../../lib/gagList";
import { useHoverFrame } from "../../../lib/hoverFrames";
import { tickStep } from "../../../lib/laneGeometry";
import { inTimeOrder, outerBounds } from "../../../lib/suggestions";
import type { WaveformTiles } from "../../../lib/waveform";
import { useSelectionSegments } from "../../../state/cutting";
import { useExportedClips } from "../../../state/exportedClips";
import { useExports } from "../../../state/exports";
import { dragNewSelection, selectHighlight, selectSegment, shownSegments, useHighlights } from "../../../state/highlights";
import { onThemeChange } from "../../../state/ui";
import { goToMarker, goToMoment, useView, zoomToRange } from "../../../state/view";
import type { Analysis } from "../useAnalysis";
import { fakeExports, isHour, useProto } from "./state";
import { useLook } from "../../../proto/look/state";

export type VariantProps = { data: Data };

export type Data = {
  id: string;
  tiles: WaveformTiles;
  spikes: Spike[];
  finding: boolean;
  markers: Marker[];
  gaps: Gap[];
  segS: number;
  records: HighlightRecord[];
  gags: Gag[];
  gagShown: Gag | undefined;
  selectedId: string | null;
  exports: LaneMark[];
  selectedSpike: number | null;
};

export function useData(detail: SessionDetail, analysis: Analysis): Data | null {
  const id = detail.summary.id;
  const listing = useHighlights((s) => (s.id === id && s.state.kind === "ready" ? s.state.listing : null));
  const selectedId = useHighlights((s) => s.selectedId);
  const gagId = useHighlights((s) => s.selectedGagId);
  useHighlights((s) => s.draft);
  useHighlights((s) => s.edits);
  const selectedSpike = useView((s) => s.selectedSpike);
  const clips = useExportedClips((s) => (s.id === id ? s.clips : null));
  const jobs = useExports((s) => s.jobs);
  const progress = useProto((s) => s.progress);
  const hour = isHour(detail.summary.durationS);
  const real = useMemo(() => laneMarks(id, clips ?? [], jobs), [id, clips, jobs]);
  const exports = useMemo(() => (hour ? [...fakeExports(progress), ...real] : real), [hour, progress, real]);
  const records = useMemo(() => (listing ? inTimeOrder(listing.records) : []).filter((r) => r.status !== "ignored"), [listing]);
  if (analysis.status.kind !== "ready" || !analysis.tiles) return null;
  const gags = (listing?.gags ?? []) as Gag[];
  return {
    id, records, gags, selectedId, exports, selectedSpike,
    tiles: analysis.tiles, spikes: analysis.spikes, finding: analysis.laugh.kind === "running",
    markers: detail.markers, gaps: analysis.status.meta.gaps, segS: detail.mpd?.segmentDurationS ?? 3,
    gagShown: highlightedGag(gags, selectedId, gagId),
  };
}

/** Time to px on lanes `width` wide. */
export type Scale = { width: number; start: number; end: number; pxPerS: number; x: (t: number) => number };

export function useScale(width: number): Scale {
  const start = useView((s) => s.viewStartS);
  const end = useView((s) => s.viewEndS);
  const pxPerS = width / Math.max(0.001, end - start);
  return { width, start, end, pxPerS, x: (t) => (t - start) * pxPerS };
}

export function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: Math.floor(e.contentRect.width), h: Math.floor(e.contentRect.height) }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

const FAMILY: Record<string, string> = { inter: "Inter Variable", source: "Source Sans 3 Variable", plex: "IBM Plex Sans Variable", system: "system-ui" };
const measure = document.createElement("canvas").getContext("2d")!;
export function textW(text: string) {
  measure.font = `500 11.5px ${FAMILY[document.documentElement.dataset.font ?? "system"]}`;
  return measure.measureText(text).width;
}

export const KIND_ICON: Record<string, LucideIcon> = { funny: Laugh, hype: Flame, fail: Skull, story: BookOpen, other: CircleDot };
export const markerIcon = (m: Marker): LucideIcon => (m.kind === "usermarker" ? Flag : m.kind === "error" ? TriangleAlert : Trophy);
export const markerTitle = (m: Marker) => (m.kind === "error" ? "Recording failed" : m.title || "Bookmark");
export const markTitle = (m: LaneMark) => (m.kind === "pending" ? m.name : m.clip.name) ?? formatTimecode(m.endS - m.startS);

/** Px boxes of an item's segments, at least `min` wide; null when it is out of sight. */
export function boxesOf(segments: readonly Segment[], sc: Scale, min = 4) {
  const boxes = segments.map((s) => {
    const x0 = sc.x(s.startS);
    const w = Math.max(min, sc.x(s.endS) - x0);
    // Cut at the left edge, so that a label stays in sight.
    const x = Math.max(-4, x0);
    return { x, w: Math.max(0, Math.min(sc.width + 4, x0 + w) - x) };
  });
  const x = boxes[0].x;
  const end = Math.max(...boxes.map((b) => b.x + b.w));
  return end < 0 || sc.x(segments[0].startS) > sc.width ? null : { boxes, x, end };
}

// --- what a click on `data-hit` does ------------------------------------------------------------

function hit(what: string, data: Data) {
  const [kind, id, extra] = what.split("|");
  if (kind === "rec") {
    const r = data.records.find((x) => x.id === id);
    if (!r) return;
    if (r.id === data.selectedId && extra !== "" && shownSegments(r).length > 1) selectSegment(r, Number(extra));
    else selectHighlight(r);
  }
  if (kind === "spike") goToMoment(Number(id), data.spikes[Number(id)].startS);
  if (kind === "marker") goToMarker(Number(id));
  if (kind === "zoom") zoomToRange(Number(id), Number(extra));
  if (kind === "export") {
    const m = data.exports[Number(id)];
    useView.getState().setSelection(m.startS, m.endS, gapsBetween(m.segments));
  }
}

/** Previous or next item of a track, from the playhead. */
export function StepButtons({ times, go, what }: { times: number[]; go: (i: number) => void; what: string }) {
  const step = (dir: 1 | -1) => {
    const t = useView.getState().playheadS;
    const order = times.map((s, i) => ({ s, i })).sort((a, b) => a.s - b.s);
    const next = dir === 1 ? order.find((o) => o.s > t + 0.3) : order.reverse().find((o) => o.s < t - 1.5);
    if (next) go(next.i);
  };
  return (
    <span className="pt-steps">
      <button aria-label={`Previous ${what}`} title={`Previous ${what}`} onClick={() => step(-1)}><ChevronLeft size={13} /></button>
      <button aria-label={`Next ${what}`} title={`Next ${what}`} onClick={() => step(1)}><ChevronRight size={13} /></button>
    </span>
  );
}

// --- the frame of all variants: pan, zoom, select, hover ------------------------------------------

type Drag = { kind: "pan"; x: number; view: [number, number]; moved: boolean; hit: string | null } | { kind: "select"; anchor: number; drawn: boolean };

/** `head`: width of the header column. The children are rows; lanes start at `head`. */
export function TrackFrame({ data, head, sc, laneRef, children, edges = "all" }: { data: Data; head: number; sc: Scale; laneRef: React.RefObject<HTMLDivElement | null>; children: ReactNode; edges?: "all" | "none" }) {
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [hover, setHover] = useState<{ x: number; y: number; t: number; tip: string | null } | null>(null);
  const frame = useHoverFrame(data.id, hover?.t ?? null, data.segS);
  const segments = useSelectionSegments();

  const timeAt = (clientX: number) => {
    const r = laneRef.current!.getBoundingClientRect();
    const { viewStartS, viewEndS } = useView.getState();
    return viewStartS + ((clientX - r.left) / Math.max(1, r.width)) * (viewEndS - viewStartS);
  };
  const inLanes = (e: { clientX: number; target: EventTarget }) =>
    e.clientX >= laneRef.current!.getBoundingClientRect().left && !(e.target as Element).closest(".pt-own");

  useEffect(() => {
    const el = root.current!;
    const onWheel = (e: WheelEvent) => {
      // Over the headers the wheel scrolls the tracks, over the lanes it zooms.
      if (e.clientX < laneRef.current!.getBoundingClientRect().left) return;
      e.preventDefault();
      setHover(null);
      const { viewStartS: a, viewEndS: b, setView, setFollow } = useView.getState();
      const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        const d = ((e.shiftKey ? delta || e.deltaX : e.deltaX) * (b - a)) / laneRef.current!.clientWidth;
        setFollow(false);
        return setView(a + d, b + d);
      }
      const at = timeAt(e.clientX);
      const span = (b - a) * Math.exp(delta * 0.0015);
      const start = at - ((at - a) / (b - a)) * span;
      setView(start, start + span);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  });

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || !inLanes(e)) return;
    const { viewStartS, viewEndS, inS, outS, setSelection } = useView.getState();
    e.currentTarget.setPointerCapture(e.pointerId);
    const edge = (e.target as Element).closest<HTMLElement>("[data-edge]")?.dataset.edge;
    if (edge) drag.current = { kind: "select", anchor: (edge === "in" ? outS : inS) ?? 0, drawn: false };
    else if (e.shiftKey) {
      const t = timeAt(e.clientX);
      drag.current = { kind: "select", anchor: t, drawn: true };
      setSelection(t, t);
    } else {
      const target = (e.target as Element).closest<HTMLElement>("[data-hit]")?.dataset.hit ?? null;
      drag.current = { kind: "pan", x: e.clientX, view: [viewStartS, viewEndS], moved: false, hit: target };
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    const t = timeAt(e.clientX);
    if (d?.kind === "select") {
      if (d.drawn) dragNewSelection(d.anchor, t);
      else useView.getState().dragSelection(d.anchor, t);
      return setHover({ x: e.clientX, y: e.clientY, t: Math.max(0, t), tip: null });
    }
    if (d?.kind === "pan") {
      if (Math.abs(e.clientX - d.x) > 3 && !d.moved) {
        d.moved = true;
        useView.getState().setFollow(false);
      }
      if (!d.moved) return;
      setHover(null);
      const dt = ((d.x - e.clientX) / sc.width) * (d.view[1] - d.view[0]);
      return useView.getState().setView(d.view[0] + dt, d.view[1] + dt);
    }
    if (!inLanes(e)) return setHover(null);
    const tip = (e.target as Element).closest<HTMLElement>("[data-tip]")?.dataset.tip ?? null;
    setHover({ x: e.clientX, y: e.clientY, t: Math.min(Math.max(0, t), useView.getState().durationS), tip });
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (d?.kind === "pan" && !d.moved) {
      if (d.hit) hit(d.hit, data);
      else useView.getState().seek(timeAt(e.clientX));
    }
    const { inS, outS, clearSelection } = useView.getState();
    if (d?.kind === "select" && inS !== null && outS !== null && outS - inS < 0.05) clearSelection();
  };

  const bounds = segments && segments.length > 0 ? outerBounds({ segments }) : null;
  return (
    <div
      ref={root}
      className="pt-frame"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerLeave={() => setHover(null)}
    >
      <div className="pt-content">
        {children}
        {/* Over every track: gaps in the recording, the selection and the playhead. */}
        <div className="pt-over" ref={laneRef} style={{ left: head }}>
          {data.gaps.map((g) => <div key={g.startS} className="pt-gap" style={{ left: sc.x(g.startS), width: Math.max(1, (g.endS - g.startS) * sc.pxPerS) }} />)}
          {bounds && segments!.map((s, i) => <div key={i} className="pt-sel" style={{ left: sc.x(s.startS), width: Math.max(1, (s.endS - s.startS) * sc.pxPerS) }} />)}
          {bounds && edges === "all" && (
            <>
              <div className="pt-edge" data-edge="in" style={{ left: sc.x(bounds.startS) - 4 }} />
              <div className="pt-edge" data-edge="out" style={{ left: sc.x(bounds.endS) - 4 }} />
            </>
          )}
          <CutFrom sc={sc} />
          <Playhead sc={sc} />
        </div>
      </div>
      {hover && (
        <div className="timeline-frame pt-hover" style={{ left: Math.min(window.innerWidth - 180, Math.max(8, hover.x - 70)), bottom: window.innerHeight - hover.y + 14 }}>
          {frame && <img src={frame.src} alt="" className={frame.exact ? undefined : "stale"} />}
          <div className="timeline-frame-text">
            <span className="mono">{formatTimecode(hover.t, 1)}</span>
          </div>
          {hover.tip && <div className="pt-tip">{hover.tip}</div>}
        </div>
      )}
    </div>
  );
}

function Playhead({ sc }: { sc: Scale }) {
  const t = useView((s) => s.playheadS);
  const x = sc.x(t);
  return x < 0 || x > sc.width ? null : <div className="pt-playhead" style={{ left: x }} />;
}

function CutFrom({ sc }: { sc: Scale }) {
  const from = useView((s) => s.cutFromS);
  const t = useView((s) => s.playheadS);
  if (from === null) return null;
  return <div className="pt-cutfrom" style={{ left: sc.x(Math.min(from, t)), width: Math.abs(t - from) * sc.pxPerS }} />;
}

export function Ticks({ sc }: { sc: Scale }) {
  const step = tickStep(sc.pxPerS, 90);
  const out = [];
  for (let t = Math.ceil(sc.start / step) * step; t <= sc.end; t += step) out.push(t);
  return <>{out.map((t) => <span key={t} className="pt-tick" style={{ left: sc.x(t) }}>{formatTimecode(t, step < 1 ? 1 : 0)}</span>)}</>;
}

/** The waveform; `tint` draws the bars in these stretches in the moment colour. `whole`: the entire recording. */
export function Wave({ data, width, height, tint, whole }: { data: Data; width: number; height: number; tint?: readonly Segment[]; whole?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const { tiles } = data;
  useEffect(() => {
    let frame = 0;
    const draw = () => {
      const canvas = ref.current;
      if (!canvas || width <= 0 || height <= 0) return;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      const ctx = canvas.getContext("2d")!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const { viewStartS, viewEndS, durationS } = useView.getState();
      const [t0, t1] = whole ? [0, durationS] : [viewStartS, viewEndS];
      if (t1 <= t0) return;
      const cs = getComputedStyle(canvas);
      const v = (n: string) => cs.getPropertyValue(n).trim();
      const perPx = (t1 - t0) / width;
      const level = whole ? tiles.topLevel : tiles.pickLevel(perPx);
      const half = height / 2;
      const hot = new Uint8Array(width);
      for (const s of tint ?? []) for (let x = Math.max(0, Math.floor((s.startS - t0) / perPx)); x <= Math.min(width - 1, (s.endS - t0) / perPx); x++) hot[x] = 1;
      for (let x = 0; x < width; x++) {
        const s = tiles.summarize(level, t0 + x * perPx, t0 + (x + 1) * perPx);
        if (!s) continue;
        const top = half - Math.min(1, s.max) * half;
        const bottom = half - Math.max(-1, s.min) * half;
        ctx.globalAlpha = hot[x] ? 0.55 : 1;
        ctx.fillStyle = v(hot[x] ? "--spike" : "--wave");
        ctx.fillRect(x, top, 1, Math.max(1, bottom - top));
        if (whole) continue;
        const r = Math.min(1, s.rms) * half;
        ctx.globalAlpha = 1;
        ctx.fillStyle = v(hot[x] ? "--spike" : "--wave-rms");
        ctx.fillRect(x, half - r, 1, Math.max(1, 2 * r));
      }
    };
    const redraw = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(draw);
    };
    redraw();
    const stop = [tiles.subscribe(redraw), useView.subscribe(redraw), onThemeChange(redraw), useLook.subscribe(redraw)];
    return () => {
      stop.forEach((s) => s());
      cancelAnimationFrame(frame);
    };
  }, [tiles, width, height, tint, whole]);
  return <canvas ref={ref} style={{ width, height, display: "block" }} />;
}

/** The whole recording as a strip whose window pans the view; it takes its own pointer events. */
export function Overview({ height, children }: { height: number; children: (width: number, x: (t: number) => number) => ReactNode }) {
  const [ref, { w }] = useSize<HTMLDivElement>();
  const { durationS, viewStartS, viewEndS } = useView();
  const grab = useRef<number | null>(null);
  const x = (t: number) => (t / Math.max(1, durationS)) * w;
  const at = (e: React.PointerEvent) => ((e.clientX - ref.current!.getBoundingClientRect().left) / Math.max(1, w)) * durationS;
  return (
    <div
      ref={ref}
      className="pt-overview pt-own"
      style={{ height }}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        const t = at(e);
        const inside = t >= viewStartS && t <= viewEndS;
        grab.current = inside ? t - viewStartS : (viewEndS - viewStartS) / 2;
        useView.getState().setFollow(false);
        if (!inside) useView.getState().setView(t - grab.current, t + grab.current);
      }}
      onPointerMove={(e) => {
        if (grab.current === null) return;
        const s = at(e) - grab.current;
        useView.getState().setView(s, s + viewEndS - viewStartS);
      }}
      onPointerUp={() => (grab.current = null)}
    >
      {children(w, x)}
      <div className="pt-window" style={{ left: x(viewStartS), width: Math.max(4, x(viewEndS) - x(viewStartS)) }} />
    </div>
  );
}

export const recTip = (r: HighlightRecord, gag: Gag | undefined) =>
  `${r.title}\n${r.kind} · ★ ${r.rank} · ${r.status === "kept" ? "kept" : "pending"}${gag ? `\nRunning gag: ${gag.title}` : ""}`;
