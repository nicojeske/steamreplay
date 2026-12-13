import { useEffect, useRef, useState } from "react";
import { MIN_MARK_PX, type LaneMark } from "../../lib/exportMarks";
import { onThemeChange } from "../../state/ui";
import { useView } from "../../state/view";

const HEIGHT = 22;

/** The clips exported from the recording on the timeline's time axis; overlapping ones show through each other. */
export function ExportsLane({ marks }: { marks: readonly LaneMark[] }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);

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
        const x0 = toX(m.startS);
        const x1 = Math.max(toX(m.endS), x0 + MIN_MARK_PX);
        if (x1 < 0 || x0 > width) continue;
        // Each fill is translucent, so a stretch exported twice is drawn darker.
        ctx.globalAlpha = 0.35;
        ctx.fillRect(x0, 3, x1 - x0, HEIGHT - 6);
        ctx.globalAlpha = 0.9;
        ctx.strokeRect(x0 + 0.75, 3.75, x1 - x0 - 1.5, HEIGHT - 7.5);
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

  return (
    <div ref={wrapRef} className="loudness-lane exports-lane" title="Clips you exported from this recording">
      <canvas ref={canvasRef} style={{ width: "100%", height: HEIGHT }} />
    </div>
  );
}
