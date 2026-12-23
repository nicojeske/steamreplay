// PROTOTYPE (#140), throwaway. The bar to flip through the variants; at the top, as the timeline is at the bottom.
import { ChevronLeft, ChevronRight } from "lucide-react";
import { VARIANTS, setVariant, useProto } from "./state";

export function Switcher() {
  const { variant, finding } = useProto();
  const i = VARIANTS.findIndex((v) => v.key === variant);
  const go = (d: number) => setVariant(VARIANTS[(i + d + VARIANTS.length) % VARIANTS.length].key);
  if (!import.meta.env.DEV) return null;
  return (
    <div className="pt-switcher">
      <button aria-label="Previous variant" onClick={() => go(-1)}><ChevronLeft size={16} /></button>
      <span><b>{variant === "today" ? "–" : variant}</b> {VARIANTS[i].name}</span>
      <button aria-label="Next variant" onClick={() => go(1)}><ChevronRight size={16} /></button>
      <button className="pt-switch-data" onClick={() => useProto.setState({ finding: !finding })}>{finding ? "Still finding laughs (197 loud)" : "Laughs found (32)"}</button>
    </div>
  );
}
