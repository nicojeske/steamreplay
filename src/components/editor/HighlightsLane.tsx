import { useEffect, useRef, useState } from "react";
import type { HighlightRecord } from "../../bindings";
import { highlightedGag } from "../../lib/gagList";
import { segmentBoxes } from "../../lib/laneGeometry";
import { inTimeOrder, outerBounds } from "../../lib/suggestions";
import { selectHighlight, selectSegment, shownSegments, useHighlights } from "../../state/highlights";
import { onThemeChange } from "../../state/ui";
import { useView } from "../../state/view";

const HEIGHT = 22;
/** Marks are at least this wide, so a short suggestion stays clickable at any zoom. */
const MIN_MARK_PX = 4;

/** The suggestions of the recording on the timeline's time axis: pending outlined, kept filled per kind. */
export function HighlightsLane({ sessionId }: { sessionId: string }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const records = useHighlights((s) => (s.id === sessionId && s.state.kind === "ready" ? s.state.listing.records : null));
  const selectedId = useHighlights((s) => s.selectedId);
  const draft = useHighlights((s) => s.draft);
  const edits = useHighlights((s) => s.edits);
  const gags = useHighlights((s) => (s.id === sessionId && s.state.kind === "ready" ? s.state.listing.gags : null));
  const gagId = useHighlights((s) => s.selectedGagId);
  const gagMembers = highlightedGag(gags ?? [], selectedId, gagId)?.members;

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const marks = records ? inTimeOrder(records) : [];
    const draw = () => {
      const canvas = canvasRef.current;
      if (!canvas || width === 0) return;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(HEIGHT * dpr);
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, HEIGHT);
      const cs = getComputedStyle(canvas);
      const { viewStartS, viewEndS } = useView.getState();
      const span = viewEndS - viewStartS;
      if (span <= 0) return;
      const toX = (t: number) => ((t - viewStartS) / span) * width;
      for (const r of marks) {
        const segments = shownSegments(r);
        if (toX(segments[segments.length - 1].endS) + MIN_MARK_PX < 0 || toX(segments[0].startS) > width) continue;
        const color = cs.getPropertyValue(`--kind-${r.kind}`).trim() || cs.getPropertyValue("--accent").trim();
        const selected = r.id === selectedId;
        ctx.fillStyle = color;
        ctx.strokeStyle = color;
        ctx.lineWidth = selected ? 3 : 1.5;
        let prevX1: number | null = null;
        for (const { x: x0, w } of segmentBoxes(segments, toX, MIN_MARK_PX)) {
          const x1 = x0 + w;
          // The segments of one record read as one item: a thin connector across each gap.
          if (prevX1 !== null && x0 > prevX1) ctx.fillRect(prevX1, HEIGHT / 2 - 0.5, x0 - prevX1, 1);
          prevX1 = x1;
          if (r.status === "kept") ctx.fillRect(x0, 3, x1 - x0, HEIGHT - 6);
          ctx.strokeRect(x0 + 0.75, 3.75, x1 - x0 - 1.5, HEIGHT - 7.5);
        }
        // The members of the selected running gag get a second, outer outline around the whole record.
        if (gagMembers?.includes(r.id) && prevX1 !== null) {
          const x0 = toX(segments[0].startS);
          ctx.strokeStyle = cs.getPropertyValue("--text").trim() || color;
          ctx.lineWidth = 1.5;
          ctx.strokeRect(x0 - 1.25, 0.75, prevX1 - x0 + 2.5, HEIGHT - 1.5);
        }
      }
    };
    draw();
    let frame = 0;
    const redraw = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(draw);
    };
    const unsubscribe = useView.subscribe(redraw);
    const unsubscribeTheme = onThemeChange(redraw);
    return () => {
      unsubscribe();
      unsubscribeTheme();
      cancelAnimationFrame(frame);
    };
  }, [records, selectedId, draft, edits, gagMembers, width]);

  /** The record under the pointer, and the index of its segment there (null: in a gap of it). */
  const pick = (e: React.PointerEvent<HTMLDivElement>): { r: HighlightRecord; segment: number | null } | null => {
    if (!records) return null;
    const { viewStartS, viewEndS } = useView.getState();
    const pxS = (viewEndS - viewStartS) / width;
    const t = viewStartS + (e.clientX - e.currentTarget.getBoundingClientRect().left - 1) * pxS;
    // The shortest mark under the pointer wins, so a suggestion inside another stays reachable.
    const bounds = (r: HighlightRecord) => outerBounds({ segments: shownSegments(r) });
    const length = (r: HighlightRecord) => bounds(r).endS - bounds(r).startS;
    const under = inTimeOrder(records).filter((r) => {
      const { startS, endS } = bounds(r);
      return t >= startS - 2 * pxS && t <= Math.max(endS, startS + MIN_MARK_PX * pxS) + 2 * pxS;
    });
    under.sort((a, b) => length(a) - length(b));
    const r = under[0];
    if (!r) return null;
    const segment = shownSegments(r).findIndex(
      (s) => t >= s.startS - 2 * pxS && t <= Math.max(s.endS, s.startS + MIN_MARK_PX * pxS) + 2 * pxS,
    );
    return { r, segment: segment < 0 ? null : segment };
  };

  return (
    <div
      ref={wrapRef}
      className="loudness-lane highlights-lane"
      title="Claude's suggestions: outlined are pending, filled are kept. Click one to select it, then click one of its segments to trim it."
      onPointerUp={(e) => {
        const hit = pick(e);
        if (!hit) return;
        // A segment of the selected record becomes the in/out selection; anything else selects the record.
        const { r, segment } = hit;
        if (r.id === selectedId && segment !== null && shownSegments(r).length > 1) selectSegment(r, segment);
        else selectHighlight(r);
      }}
    >
      <canvas ref={canvasRef} style={{ width: "100%", height: HEIGHT }} />
    </div>
  );
}
