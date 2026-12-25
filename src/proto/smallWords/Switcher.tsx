// PROTOTYPE, throwaway. The yellow bar: flips through the ways and says how many words in view can be read.
import { useEffect } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { openClipEditor, useClipEditor } from "../../state/clipEditor";
import { useReviewQueue } from "../../state/reviewStates";
import { listedEntries } from "../../lib/reviewQueue";
import { isTyping } from "../../lib/shortcuts";
import { step, useSmallWords, WAYS } from "./state";

export function Switcher() {
  const { way, count, pxPerSecond } = useSmallWords();
  const open = useClipEditor((s) => s.entry !== null);
  const clip = listedEntries(useReviewQueue())[0];
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "v" || e.ctrlKey || e.altKey || e.metaKey || isTyping(e.target)) return;
      e.preventDefault();
      step(e.shiftKey ? -1 : 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  if (!import.meta.env.DEV) return null;
  return (
    <div className="sw-switcher" onMouseDown={(e) => e.preventDefault() /* The focus stays, so the keys still work. */}>
      <button aria-label="Previous way" onClick={() => step(-1)}><ChevronLeft size={15} /></button>
      <span><b>{way}</b> {WAYS.find((w) => w.key === way)?.name}</span>
      <button aria-label="Next way" title="V, back with Shift+V" onClick={() => step(1)}><ChevronRight size={15} /></button>
      {open ? (
        <span className="num">{count ? `${count.read} of ${count.all} words in view readable` : "zoom in to see words"} · {Math.round(pxPerSecond)} px/s</span>
      ) : (
        <button disabled={!clip} onClick={() => void openClipEditor(clip)}>{clip ? "Open a clip" : "Pick a clip"}</button>
      )}
      <span>nothing is saved</span>
    </div>
  );
}
