import { useEffect, useRef, useState } from "react";
import { Popover } from "radix-ui";
import { gapsBetween } from "../../lib/cuts";
import { MIN_MARK_PX, pickMark, type LaneMark } from "../../lib/exportMarks";
import { segmentBoxes } from "../../lib/laneGeometry";
import { onThemeChange } from "../../state/ui";
import { useView } from "../../state/view";
import { MarkDetails } from "./MarkDetails";

const HEIGHT = 22;
/** A mark's box: this far from the lane's top and bottom, and its outline inset by half the line width. */
const MARK_INSET_Y = 3;
const OUTLINE_INSET = 0.75;

/** The clips exported from the recording on the timeline's time axis; overlapping ones show through each other. */
export function ExportsLane({ marks, sessionId, gameName }: { marks: readonly LaneMark[]; sessionId: string; gameName: string }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  /** The mark whose popover is open and where it sat (px in the lane) when it was clicked. */
  const [open, setOpen] = useState<{ key: string; x: number; w: number } | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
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
      const color = getComputedStyle(canvas).getPropertyValue("--export-mark").trim() || "#999";
      const { viewStartS, viewEndS } = useView.getState();
      const span = viewEndS - viewStartS;
      if (span <= 0) return;
      const toX = (t: number) => ((t - viewStartS) / span) * width;
      ctx.fillStyle = color;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      for (const m of marks) {
        const boxes = segmentBoxes(m.segments, toX, MIN_MARK_PX);
        const x0 = boxes[0].x;
        const last = boxes[boxes.length - 1];
        if (last.x + last.w < 0 || x0 > width) continue;
        // The segments of one clip read as one item: a thin connector across each gap.
        ctx.globalAlpha = 0.9;
        boxes.slice(1).forEach(({ x }, i) => {
          const from = boxes[i].x + boxes[i].w;
          if (x > from) ctx.fillRect(from, HEIGHT / 2 - 0.5, x - from, 1);
        });
        if (m.kind === "pending") {
          // Pending: an outline, a faint fill and a stronger fill up to the progress, which runs over
          // the segments only.
          let done = m.fraction * boxes.reduce((sum, { w }) => sum + w, 0);
          for (const { x, w } of boxes) {
            ctx.globalAlpha = 0.15;
            fillMark(ctx, x, w);
            ctx.globalAlpha = 0.45;
            fillMark(ctx, x, Math.min(w, done));
            done = Math.max(0, done - w);
            ctx.globalAlpha = 0.9;
            ctx.setLineDash([4, 3]);
            outlineMark(ctx, x, w);
            ctx.setLineDash([]);
          }
          continue;
        }
        for (const { x, w } of boxes) {
          // Each fill is translucent, so a stretch exported twice is drawn darker.
          ctx.globalAlpha = 0.35;
          fillMark(ctx, x, w);
          ctx.globalAlpha = 0.9;
          outlineMark(ctx, x, w);
        }
        if (m.shared) {
          // The shared indicator: a small solid dot inside the mark's start.
          ctx.beginPath();
          ctx.arc(x0 + 7, HEIGHT / 2, 2.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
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
  }, [marks, width]);

  // The popover is anchored at view pixels: panning or zooming moves the mark away, so it closes.
  useEffect(() => {
    if (!open) return;
    const start = useView.getState();
    return useView.subscribe((s) => {
      if (s.viewStartS !== start.viewStartS || s.viewEndS !== start.viewEndS) setOpen(null);
    });
  }, [open]);

  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const { viewStartS, viewEndS } = useView.getState();
    const span = viewEndS - viewStartS;
    if (width === 0 || span <= 0) return;
    const pxS = span / width;
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left - 1;
    const mark = pickMark(marks, viewStartS + x * pxS, pxS);
    if (!mark) return;
    if (mark.kind === "finished") useView.getState().setSelection(mark.startS, mark.endS, gapsBetween(mark.segments));
    const x0 = ((mark.startS - viewStartS) / span) * width;
    setOpen({ key: markKey(mark), x: x0, w: Math.max(((mark.endS - mark.startS) / span) * width, MIN_MARK_PX) });
  };

  // Read the mark again from the current list: the reload after an upload replaces the clip.
  const current = open ? (marks.find((m) => markKey(m) === open.key) ?? null) : null;

  return (
    <Popover.Root open={!!current} onOpenChange={(o) => !o && setOpen(null)}>
      <div
        ref={wrapRef}
        className="loudness-lane exports-lane"
        title="Clips you exported from this recording. Click one to select it."
        onPointerUp={onPointerUp}
      >
        <canvas ref={canvasRef} style={{ width: "100%", height: HEIGHT }} />
        {open && (
          <Popover.Anchor style={{ position: "absolute", top: 0, left: open.x, width: open.w, height: HEIGHT, pointerEvents: "none" }} />
        )}
      </div>
      {current && (
        <Popover.Portal>
          <Popover.Content
            className="popover mark-popover"
            side="top"
            sideOffset={6}
            collisionPadding={8}
            onOpenAutoFocus={(e) => e.preventDefault()}
          >
            <MarkDetails mark={current} sessionId={sessionId} gameName={gameName} />
          </Popover.Content>
        </Popover.Portal>
      )}
    </Popover.Root>
  );
}

function fillMark(ctx: CanvasRenderingContext2D, x: number, w: number) {
  ctx.fillRect(x, MARK_INSET_Y, w, HEIGHT - 2 * MARK_INSET_Y);
}

function outlineMark(ctx: CanvasRenderingContext2D, x: number, w: number) {
  ctx.strokeRect(
    x + OUTLINE_INSET,
    MARK_INSET_Y + OUTLINE_INSET,
    w - 2 * OUTLINE_INSET,
    HEIGHT - 2 * (MARK_INSET_Y + OUTLINE_INSET),
  );
}

/** Identifies a mark across reloads of the list; a pending mark by its job id. */
function markKey(m: LaneMark): string {
  return m.kind === "pending" ? `pending:${m.jobId}` : `finished:${m.clip.path}`;
}
