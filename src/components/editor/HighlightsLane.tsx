import { useEffect, useRef, useState } from "react";
import type { Record as Highlight } from "../../bindings";
import { inTimeOrder } from "../../lib/suggestions";
import { selectHighlight, useHighlights } from "../../state/highlights";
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

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Not read yet (the Highlights tab was never mounted for this recording): read it now.
  useEffect(() => {
    if (useHighlights.getState().id !== sessionId) void useHighlights.getState().load(sessionId);
  }, [sessionId]);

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
      const { viewStartS, viewEndS, inS, outS } = useView.getState();
      const span = viewEndS - viewStartS;
      if (span <= 0) return;
      const toX = (t: number) => ((t - viewStartS) / span) * width;
      for (const r of marks) {
        const x0 = toX(r.startS);
        const x1 = Math.max(toX(r.endS), x0 + MIN_MARK_PX);
        if (x1 < 0 || x0 > width) continue;
        const color = cs.getPropertyValue(`--kind-${r.kind}`).trim() || cs.getPropertyValue("--accent").trim();
        const selected = r.id === selectedId && inS === r.startS && outS === r.endS;
        ctx.fillStyle = color;
        ctx.strokeStyle = color;
        ctx.lineWidth = selected ? 3 : 1.5;
        if (r.status === "kept") ctx.fillRect(x0, 3, x1 - x0, HEIGHT - 6);
        ctx.strokeRect(x0 + 0.75, 3.75, x1 - x0 - 1.5, HEIGHT - 7.5);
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
  }, [records, selectedId, width]);

  const pick = (e: React.PointerEvent<HTMLDivElement>): Highlight | null => {
    if (!records) return null;
    const { viewStartS, viewEndS } = useView.getState();
    const pxS = (viewEndS - viewStartS) / width;
    const t = viewStartS + (e.clientX - e.currentTarget.getBoundingClientRect().left - 1) * pxS;
    // The shortest mark under the pointer wins, so a suggestion inside another stays reachable.
    const under = inTimeOrder(records).filter((r) => t >= r.startS - 2 * pxS && t <= Math.max(r.endS, r.startS + MIN_MARK_PX * pxS) + 2 * pxS);
    under.sort((a, b) => a.endS - a.startS - (b.endS - b.startS));
    return under[0] ?? null;
  };

  return (
    <div
      ref={wrapRef}
      className="loudness-lane highlights-lane"
      title="Claude's suggestions: outlined are pending, filled are kept. Click one to select it."
      onPointerUp={(e) => {
        const r = pick(e);
        if (r) selectHighlight(r);
      }}
    >
      <canvas ref={canvasRef} style={{ width: "100%", height: HEIGHT }} />
    </div>
  );
}
