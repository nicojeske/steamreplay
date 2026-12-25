import { useEffect, useMemo, useState } from "react";

const ctx = document.createElement("canvas").getContext("2d");

/** Measures texts in the blocks' font and remembers them; `load` only tells one measure from the next. */
function newMeasure(load: number): (text: string) => number {
  void load;
  if (!ctx) return () => 0;
  // As `.block` in timeline.css and `.sl-block` in clipEditor.css.
  const root = getComputedStyle(document.documentElement);
  const font = `500 ${root.getPropertyValue("--text-xs").trim()} ${root.getPropertyValue("--font-sans").trim()}`;
  const widths = new Map<string, number>();
  return (text) => {
    let width = widths.get(text);
    if (width === undefined) {
      ctx.font = font;
      widths.set(text, (width = Math.ceil(ctx.measureText(text).width)));
    }
    return width;
  };
}

/** How wide a text is on a block, px. A new function once a font has loaded, which may be the one the blocks use. */
export function useTextMeasure(): (text: string) => number {
  const [loads, setLoads] = useState(0);
  useEffect(() => {
    const onLoad = () => setLoads((n) => n + 1);
    document.fonts.addEventListener("loadingdone", onLoad);
    return () => document.fonts.removeEventListener("loadingdone", onLoad);
  }, []);
  return useMemo(() => newMeasure(loads), [loads]);
}

/** How wide each of `texts` is as a block's title, px. Keep the array while nothing changes: a new one is measured again. */
export function useTextWidths(texts: readonly string[]): number[] {
  const measure = useTextMeasure();
  return useMemo(() => texts.map(measure), [texts, measure]);
}
