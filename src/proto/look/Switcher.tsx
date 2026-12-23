// PROTOTYPE (#142), throwaway. The yellow bar: flips through the looks, and switches what can be mixed.
import { ChevronLeft, ChevronRight } from "lucide-react";
import { COLOURS, DENSITY, FONTS, GLOW, GREYS, LOOKS, cycle, setLook, useLook } from "./state";
import { Sheet } from "./Sheet";
import "@fontsource-variable/inter";
import "@fontsource-variable/source-sans-3";
import "@fontsource-variable/ibm-plex-sans";
import "./look.css";

export function LookSwitcher() {
  const s = useLook();
  if (!import.meta.env.DEV) return null;
  const i = LOOKS.findIndex((l) => l.key === s.look);
  const go = (d: number) => setLook(LOOKS[(i + d + LOOKS.length) % LOOKS.length].key);
  return (
    <>
      {s.sheet && <Sheet />}
      <div className="pl-switcher lk-switcher" onMouseDown={(e) => e.preventDefault() /* The focus stays, so Space still plays. */}>
        <button aria-label="Previous look" onClick={() => go(-1)}><ChevronLeft size={16} /></button>
        <span><b>{s.look === "0" ? "–" : s.look}</b> {LOOKS[i].name}</span>
        <button aria-label="Next look" onClick={() => go(1)}><ChevronRight size={16} /></button>
        {s.look !== "0" && (
          <>
            <button className="pl-switch-opt" onClick={() => cycle("glow", GLOW)}>Glow: {GLOW[s.glow]}</button>
            <button className="pl-switch-opt" onClick={() => cycle("greys", GREYS)}>Greys: {GREYS[s.greys]}</button>
            <button className="pl-switch-opt" onClick={() => cycle("colours", COLOURS)}>Colours: {COLOURS[s.colours]}</button>
            <button className="pl-switch-opt" onClick={() => cycle("font", FONTS)}>Font: {FONTS[s.font]}</button>
            <button className="pl-switch-opt" onClick={() => cycle("density", DENSITY)}>Size: {DENSITY[s.density]}</button>
          </>
        )}
        <button className="pl-switch-opt" onClick={() => useLook.setState({ sheet: !s.sheet })}>{s.sheet ? "Back to the app" : "All controls"}</button>
      </div>
    </>
  );
}
