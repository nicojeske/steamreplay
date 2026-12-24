import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { WaveformTiles } from "../../lib/waveform";
import { onThemeChange } from "../../state/ui";
import { useClipLaneView } from "./laneView";

type Props = {
  tiles: WaveformTiles;
  /** px from the track's top edge. */
  top: number;
  height: number;
  /** The Clip's length in seconds: the track's full width. */
  duration: number;
};

/**
 * The Clip's waveform as a row of the Speakers lane: min/max bars per pixel column with the RMS
 * inside, drawn for the visible stretch only (a canvas as wide as the scroller, placed at the view's
 * start), so it lines up with the words at every zoom. Passes pointer events through, so dragging
 * on it selects a range like the ruler.
 */
export function ClipWaveformRow({ tiles, top, height, duration }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const start = useClipLaneView((s) => s.start);
  const end = useClipLaneView((s) => s.end);
  const width = Math.round(useClipLaneView((s) => s.width));
  /** Goes up when the same stretch has to be drawn again: more of the waveform is loaded, or the theme changed. */
  const [redraws, setRedraws] = useState(0);
  useEffect(() => tiles.subscribe(() => setRedraws((n) => n + 1)), [tiles]);
  useEffect(() => onThemeChange(() => setRedraws((n) => n + 1)), []);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || width <= 0 || end <= start) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const cs = getComputedStyle(canvas);
    const secPerPx = (end - start) / width;
    const level = tiles.pickLevel(secPerPx);
    const mid = height / 2;
    const half = height / 2 - 2;
    const rms: [number, number][] = [];
    ctx.fillStyle = cs.getPropertyValue("--wave").trim();
    for (let x = 0; x < width; x++) {
      const t0 = start + x * secPerPx;
      if (t0 >= tiles.meta.durationS) break;
      const s = tiles.summarize(level, t0, t0 + secPerPx);
      if (!s) continue;
      const yMax = mid - Math.min(1, s.max) * half;
      const yMin = mid - Math.max(-1, s.min) * half;
      ctx.fillRect(x, yMax, 1, Math.max(1, yMin - yMax));
      rms.push([x, Math.min(1, s.rms) * half]);
    }
    ctx.fillStyle = cs.getPropertyValue("--wave-rms").trim();
    for (const [x, r] of rms) ctx.fillRect(x, mid - r, 1, Math.max(1, 2 * r));
  }, [tiles, start, end, width, height, redraws]);

  return (
    <canvas
      ref={canvasRef}
      className="sl-wave"
      aria-label="Clip waveform"
      style={{ left: `${(start / duration) * 100}%`, top, width, height }}
    />
  );
}
