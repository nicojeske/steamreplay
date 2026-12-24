import { useEffect, useMemo, useState } from "react";

const ctx = document.createElement("canvas").getContext("2d");

function measure(texts: readonly string[]): number[] {
  if (!ctx) return texts.map(() => 0);
  // As `.block` in timeline.css.
  const root = getComputedStyle(document.documentElement);
  ctx.font = `500 ${root.getPropertyValue("--text-xs").trim()} ${root.getPropertyValue("--font-sans").trim()}`;
  return texts.map((text) => Math.ceil(ctx.measureText(text).width));
}

/** How wide each of `texts` is as a block's title, px. Keep the array while nothing changes: a new one is measured again. */
export function useTextWidths(texts: readonly string[]): number[] {
  /** Goes up when a font has loaded, which may be the one the titles use. */
  const [loads, setLoads] = useState(0);
  useEffect(() => {
    const onLoad = () => setLoads((n) => n + 1);
    document.fonts.addEventListener("loadingdone", onLoad);
    return () => document.fonts.removeEventListener("loadingdone", onLoad);
  }, []);
  return useMemo(() => {
    void loads;
    return measure(texts);
  }, [texts, loads]);
}
