// PROTOTYPE (#149), throwaway. The yellow bar: flips through the ways, sets the window's size, and shows what is left for the video.
import { useEffect, useState } from "react";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { openClipEditor, useClipEditor } from "../../state/clipEditor";
import { useReviewQueue } from "../Jobs";
import "../look/state";
import { setSmall, useSmall, WAYS, type SmallKey } from "./fit";
import "@fontsource-variable/ibm-plex-sans";
import "../look/look.css";
import "../clip/clip.css";
import "./small.css";

const SIZES: [number, number, string][] = [
  [1440, 900, "The size it opens at"],
  [1280, 672, "Full HD at 150 % scaling, above the taskbar"],
  [1100, 680, "Today's smallest"],
  [960, 600, "Half a Full HD screen, and lower"],
];

function videoSize() {
  const v = document.querySelector("video");
  if (!v) return null;
  const r = v.getBoundingClientRect();
  const w = Math.min(r.width, (r.height * 16) / 9);
  return `${Math.round(w)}×${Math.round((w * 9) / 16)}`;
}

export function SmallSwitcher() {
  const way = useSmall((s) => s.way);
  const open = useClipEditor((c) => c.entry);
  const { awaiting } = useReviewQueue();
  const [now, setNow] = useState("");
  useEffect(() => {
    const t = window.setInterval(() => setNow(`${window.innerWidth}×${window.innerHeight} · video ${videoSize() ?? "–"}`), 300);
    return () => window.clearInterval(t);
  }, []);
  if (!import.meta.env.DEV) return null;
  const i = WAYS.findIndex((v) => v.key === way);
  const go = (d: number) => {
    const key: SmallKey = WAYS[(i + d + WAYS.length) % WAYS.length].key;
    history.replaceState(null, "", `?small=${key}`);
    setSmall({ way: key, float: null, exportForced: false, side: "right", rightOpen: "top", leftOpen: "library", tracksOpen: true });
  };
  return (
    <div className="pl-switcher sm-switcher" onMouseDown={(e) => e.preventDefault() /* The focus stays, so Space still plays. */}>
      <button aria-label="Previous way" onClick={() => go(-1)}><ChevronLeft size={16} /></button>
      <span><b>{way}</b> {WAYS[i].name}</span>
      <button aria-label="Next way" onClick={() => go(1)}><ChevronRight size={16} /></button>
      {SIZES.map(([w, h, why]) => <button key={w} className="pl-switch-opt" title={`${w}×${h}: ${why}`} onClick={() => void getCurrentWindow().setSize(new LogicalSize(w, h))}>{w}</button>)}
      <em className="num">{now}</em>
      {!open && <button className="pl-switch-opt" disabled={!awaiting[0]} onClick={() => awaiting[0] && void openClipEditor(awaiting[0])}>Clip</button>}
    </div>
  );
}
