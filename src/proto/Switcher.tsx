// PROTOTYPE (#141), throwaway. The yellow bar to flip through the layouts.
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useProto } from "../components/editor/proto/state";
import { LAYOUTS, setLayout, setLayoutState, useLayout } from "./state";

export function LayoutSwitcher() {
  const layout = useLayout((s) => s.layout);
  const short = useLayout((s) => s.shortRows);
  const finding = useProto((s) => s.finding);
  if (!import.meta.env.DEV) return null;
  const i = LAYOUTS.findIndex((l) => l.key === layout);
  const go = (d: number) => setLayout(LAYOUTS[(i + d + LAYOUTS.length) % LAYOUTS.length].key);
  const keep = (e: React.MouseEvent) => e.preventDefault(); // The focus stays, so Space still plays.
  return (
    <div className="pl-switcher" onMouseDown={keep}>
      <button aria-label="Previous layout" onClick={() => go(-1)}><ChevronLeft size={16} /></button>
      <span><b>{layout === "today" ? "–" : layout}</b> {LAYOUTS[i].name}</span>
      <button aria-label="Next layout" onClick={() => go(1)}><ChevronRight size={16} /></button>
      {layout !== "today" && <button className="pl-switch-opt" onClick={() => setLayoutState({ shortRows: !short })}>Highlight rows: {short ? "short" : "full"}</button>}
      <button className="pl-switch-opt" onClick={() => useProto.setState({ finding: !finding })}>{finding ? "Finding laughs" : "Laughs found"}</button>
    </div>
  );
}
