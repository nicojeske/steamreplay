// PROTOTYPE (#141), throwaway. The yellow bar to flip through the layouts.
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useProto } from "../components/editor/proto/state";
import { LAYOUTS, setLayout, setLayoutState, useLayout } from "./state";

export function LayoutSwitcher() {
  const layout = useLayout((s) => s.layout);
  const leftFull = useLayout((s) => s.leftFull);
  const rows = useLayout((s) => s.rows);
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
      {layout !== "today" && <button className="pl-switch-opt" onClick={() => setLayoutState({ rows: rows === "reason" ? "today" : rows === "today" ? "short" : "reason" })}>Rows: {{ reason: "reason, buttons when selected", today: "everything, as today", short: "title only" }[rows]}</button>}
      {layout === "D" && <button className="pl-switch-opt" onClick={() => setLayoutState({ leftFull: !leftFull })}>Timeline: {leftFull ? "beside the library" : "under the library"}</button>}
      <button className="pl-switch-opt" onClick={() => useProto.setState({ finding: !finding })}>{finding ? "Finding laughs" : "Laughs found"}</button>
    </div>
  );
}
