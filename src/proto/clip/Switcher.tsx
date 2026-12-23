// PROTOTYPE (#143), throwaway. The yellow bar: flips through the clip editor's layouts and switches what can be mixed.
import { ChevronLeft, ChevronRight } from "lucide-react";
import { openClipEditor, useClipEditor } from "../../state/clipEditor";
import { useReviewQueue } from "../Jobs";
import "../look/state";
import { CLIP_VARIANTS, setDesk, setVariant, useDesk } from "./state";
import "@fontsource-variable/ibm-plex-sans";
import "../look/look.css";
import "./clip.css";

export function ClipSwitcher() {
  const s = useDesk();
  const open = useClipEditor((c) => c.entry);
  const { awaiting } = useReviewQueue();
  if (!import.meta.env.DEV) return null;
  const i = CLIP_VARIANTS.findIndex((v) => v.key === s.variant);
  const go = (d: number) => setVariant(CLIP_VARIANTS[(i + d + CLIP_VARIANTS.length) % CLIP_VARIANTS.length].key);
  return (
    <div className="pl-switcher cd-switcher" onMouseDown={(e) => e.preventDefault() /* The focus stays, so Space still plays. */}>
      <button aria-label="Previous layout" onClick={() => go(-1)}><ChevronLeft size={16} /></button>
      <span><b>{s.variant}</b> {CLIP_VARIANTS[i].name}</span>
      <button aria-label="Next layout" onClick={() => go(1)}><ChevronRight size={16} /></button>
      {open ? (
        <>
          <button className="pl-switch-opt" onClick={() => setDesk({ speakers: s.speakers === "panel" ? "headers" : "panel" })}>Speakers: {s.speakers === "panel" ? "own list" : "in the tracks"}</button>
          <button className="pl-switch-opt" onClick={() => setDesk({ words: s.words === "filled" ? "tinted" : "filled" })}>Words: {s.words}</button>
        </>
      ) : (
        <button className="pl-switch-opt" disabled={!awaiting[0]} onClick={() => awaiting[0] && void openClipEditor(awaiting[0])}>Open a clip</button>
      )}
    </div>
  );
}
