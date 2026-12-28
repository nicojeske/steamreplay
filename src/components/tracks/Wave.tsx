import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { spanOf, timeToPx, type LaneView } from "../../lib/laneGeometry";
import { drawnLevel, type WaveformTiles, type WaveTint } from "../../lib/waveform";
import { onThemeChange } from "../../state/ui";

type Props = {
  tiles: WaveformTiles;
  view: LaneView;
  width: number;
  height: number;
  /** Where two overlap, the later one shows. Keep the array while nothing changes: a new one draws again. */
  tints?: readonly WaveTint[];
  /** Factors for the height, as in `drawnLevel`: for a lane of its own scale and volume. */
  boost?: number;
  gain?: number;
  /** The whole recording at its coarsest, without the inner part: for a strip. */
  coarse?: boolean;
  /** The time in `tiles` of the view's time 0, s: not 0 for a waveform made before footage was trimmed. */
  tilesFromS?: number;
};

const NO_TINTS: readonly WaveTint[] = [];

/** The waveform of `view`: min/max bars per pixel column, with the RMS as an inner part. */
export function Wave({ tiles, view: { start, end }, width, height, tints = NO_TINTS, boost = 1, gain = 1, coarse = false, tilesFromS = 0 }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  /** Goes up when the same stretch has to be drawn again: more of the waveform is loaded, or the theme changed. */
  const [redraws, setRedraws] = useState(0);
  // Before the drawing below: what is loaded between a drawing and a later subscription would never show.
  useLayoutEffect(() => tiles.subscribe(() => setRedraws((n) => n + 1)), [tiles]);
  useEffect(() => onThemeChange(() => setRedraws((n) => n + 1)), []);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx || width <= 0 || height <= 0 || end <= start) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cs = getComputedStyle(canvas);
    const color = (name: string) => cs.getPropertyValue(name).trim();
    const [outer, inner, tinted] = [color("--wave"), color("--wave-rms"), color("--spike")];
    const view = { start, end };
    const tintAt: (WaveTint | undefined)[] = [];
    for (const tint of tints) {
      const to = Math.min(width - 1, Math.floor(timeToPx(view, width, tint.endS)));
      for (let x = Math.max(0, Math.floor(timeToPx(view, width, tint.startS))); x <= to; x++) tintAt[x] = tint;
    }
    const sPerPx = spanOf(view) / width;
    const level = coarse ? tiles.topLevel : tiles.pickLevel(sPerPx);
    const half = height / 2;
    for (let x = 0; x < width; x++) {
      const s = tiles.summarize(level, tilesFromS + start + x * sPerPx, tilesFromS + start + (x + 1) * sPerPx);
      if (!s) continue;
      const tint = tintAt[x];
      const top = half - drawnLevel(s.max, boost, gain) * half;
      const bottom = half - drawnLevel(s.min, boost, gain) * half;
      ctx.globalAlpha = tint?.outer ?? 1;
      ctx.fillStyle = tint ? tinted : outer;
      ctx.fillRect(x, top, 1, Math.max(1, bottom - top));
      if (coarse) continue;
      const rms = drawnLevel(s.rms, boost, gain) * half;
      ctx.globalAlpha = tint?.inner ?? 1;
      ctx.fillStyle = tint ? tinted : inner;
      ctx.fillRect(x, half - rms, 1, Math.max(1, 2 * rms));
    }
  }, [tiles, start, end, width, height, tints, boost, gain, coarse, tilesFromS, redraws]);

  return <canvas ref={canvasRef} style={{ width, height }} />;
}
