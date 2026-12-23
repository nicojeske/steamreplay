// PROTOTYPE (#149), throwaway. What gives way when the window gets small. Three ways, in the yellow bar or `?small=`:
//   A  Everything gets smaller: no panel ever hides; all sizes shrink towards their smallest.
//   B  Panels step aside: the video keeps its room. Export folds, the left column goes, then the right one; a rail icon
//      brings a hidden panel back as a float over the rest.
//   C  One at a time: in a narrow window either the left or the right column is open, in a low one one panel per column.
// Stored sizes and open panels are never changed by the window, so everything comes back by itself when it grows.
import { useEffect, useState } from "react";
import { create } from "zustand";
import { setLayoutState, useLayout } from "../state";

export type SmallKey = "A" | "B" | "C";
export const WAYS: { key: SmallKey; name: string }[] = [
  { key: "A", name: "Everything gets smaller" },
  { key: "B", name: "Panels step aside, icons float them back" },
  { key: "C", name: "One at a time" },
];
export type FloatKey = "library" | "jobs" | "highlights" | "moments" | "export" | "info";
type State = {
  way: SmallKey;
  /** B: the hidden panel that is shown over the rest. */
  float: FloatKey | null;
  /** B: Export unfolded by hand although it is too low for both. */
  exportForced: boolean;
  /** C: which column is open while there is room for one. */
  side: "left" | "right";
  /** C: which panel of a column is open while there is room for one. */
  leftOpen: "library" | "jobs";
  rightOpen: "top" | "bottom";
  /** C, clip editor: the Speaker tracks are open; else only their title line and the Whole clip strip. */
  tracksOpen: boolean;
};
const q = new URLSearchParams(location.search).get("small") as SmallKey | null;
export const useSmall = create<State>(() => ({ way: WAYS.some((w) => w.key === q) ? q! : "B", float: null, exportForced: false, side: "right", leftOpen: "library", rightOpen: "top", tracksOpen: true }));
export const setSmall = useSmall.setState;

const TOP = 38, STATUS = 26, RAIL = 42, GAP = 6;
export const MIN = { left: 220, right: 300, center: 560, clipCenter: 880, timeline: 230 };
/** From here on, columns stop shrinking the middle. */
const GOOD = { center: 640, clipCenter: 980 };
/** Height of the video that the timeline makes room for, and of the controls under it. */
const VIDEO_H = 360, CONTROLS = 44;

const clamp = (v: number, min: number, max: number) => Math.round(Math.min(Math.max(v, min), Math.max(min, max)));

/** Two wished widths that shrink together until `room` is met or both are at their smallest. */
function share(l: number, r: number, room: number, minL: number, minR: number): [number, number] {
  const over = l + r - room;
  if (over <= 0) return [l, r];
  const slack = Math.max(0, l - minL) + Math.max(0, r - minR);
  if (slack <= 0) return [l, r];
  const f = Math.min(1, over / slack);
  return [Math.round(l - Math.max(0, l - minL) * f), Math.round(r - Math.max(0, r - minR) * f)];
}

export type Fit = ReturnType<typeof useFit>;
export function useFit(recording: boolean, clip: boolean) {
  const [{ w, h }, setSize] = useState({ w: window.innerWidth, h: window.innerHeight });
  useEffect(() => {
    const on = () => setSize({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  const s = useLayout();
  const m = useSmall();
  const body = h - TOP - STATUS;
  const wantL = s.aLibrary || s.aJobs;
  const wantR = recording && s.bRight;
  const minCenter = clip ? MIN.clipCenter : MIN.center;
  const good = clip ? GOOD.clipCenter : GOOD.center;
  const avail = w - RAIL - (recording ? RAIL : GAP);
  const plan = (l: boolean, r: boolean) => {
    const free = avail - (l ? GAP : 0) - (r ? GAP : 0);
    const [L, R] = share(l ? s.left : 0, r ? s.right + 16 : 0, free - good, l ? MIN.left : 0, r ? MIN.right : 0);
    return { L, R, center: free - L - R };
  };

  let left = wantL, right = wantR, narrow = false;
  if (m.way !== "A" && plan(left, right).center < minCenter) {
    narrow = true;
    if (m.way === "B") {
      left = false;
      if (plan(false, right).center < minCenter) right = false;
    } else {
      const showLeft = wantL && (m.side === "left" || (!wantR && !clip));
      left = showLeft;
      right = !showLeft && wantR;
    }
  }
  const { L, R, center } = plan(left, right);

  // Heights
  const low = body < 700;
  const timelineH = m.way === "A"
    ? clamp(s.timelineH, 170, body * 0.42)
    : clamp(Math.min(s.timelineH, body - GAP - CONTROLS - Math.min(VIDEO_H, (center * 9) / 16)), Math.min(MIN.timeline, s.timelineH), body * 0.55);
  const crowded = m.way === "B" && body - GAP - s.exportH < 400;
  const exportFolded = m.way === "C" && low ? m.rightOpen === "top" : crowded ? !m.exportForced : s.exportFolded;
  const topFolded = m.way === "C" && low && m.rightOpen === "bottom";
  const exportH = m.way === "A" ? clamp(s.exportH, 150, body * 0.4) : s.exportH;
  const jobsH = m.way === "A" ? clamp(s.jobsH, 90, body * 0.25) : clamp(s.jobsH, 120, body - GAP - 300);
  const oneLeft = m.way === "C" && low && s.aLibrary && s.aJobs;
  // Clip editor
  const clipUpper = 46 + GAP + GAP + CONTROLS;
  const laneMax = m.way === "A" ? Math.round(body * 0.4) : m.way === "B" ? Math.max(190, body - clipUpper - 300) : Math.round(h * 0.6);
  const tracksFolded = m.way === "C" && low && !m.tracksOpen;

  // A float is only for a panel that has no room.
  const floatLeft = m.way === "B" && wantLeftFloat(m.float) && !left;
  const floatRight = m.way === "B" && m.float !== null && !wantLeftFloat(m.float) && recording && !right;
  useEffect(() => {
    if (m.float && !floatLeft && !floatRight) setSmall({ float: null });
  }, [m.float, floatLeft, floatRight]);
  useEffect(() => {
    if (!crowded && m.exportForced) setSmall({ exportForced: false });
  }, [crowded, m.exportForced]);

  return { way: m.way, clip, w, h, body, left, right, narrow, low, L, R, center, timelineH, exportFolded, topFolded, crowded, exportH, jobsH, oneLeft, leftOpen: m.leftOpen, laneMax, tracksFolded, float: floatLeft || floatRight ? m.float : null, floatLeft, floatRight, wantL, wantR };
}
export const wantLeftFloat = (f: FloatKey | null) => f === "library" || f === "jobs";

/** A click on an icon of the left rail. */
export function pickLeft(f: Fit, t: "library" | "jobs") {
  const s = useLayout.getState();
  const key = t === "library" ? "aLibrary" : "aJobs";
  if (f.way === "B" && f.narrow && !f.left) return setSmall({ float: useSmall.getState().float === t ? null : t });
  if (f.way === "C") {
    if (f.narrow && !f.left) {
      setLayoutState({ [key]: true });
      return setSmall({ side: "left", leftOpen: t });
    }
    if (f.oneLeft && f.leftOpen !== t) return setSmall({ leftOpen: t });
    if (f.narrow && (f.wantR || f.clip)) return setSmall({ side: "right" });
    if (!s[key]) setSmall({ leftOpen: t });
  }
  setLayoutState({ [key]: !s[key] });
}
export const leftLit = (f: Fit, t: "library" | "jobs") => {
  const s = useLayout.getState();
  if (f.floatLeft) return f.float === t;
  return f.left && (t === "library" ? s.aLibrary : s.aJobs) && (!f.oneLeft || f.leftOpen === t);
};
export const inTop = (t: string) => t === "highlights" || t === "moments";
export function pickRight(f: Fit, t: "highlights" | "moments" | "export" | "info", lit: boolean) {
  const tab = inTop(t) ? { bTop: t as "highlights" } : { bBottom: t as "export" };
  if (f.way === "B" && f.narrow && !f.right) {
    setLayoutState({ ...tab, bRight: true });
    return setSmall({ float: useSmall.getState().float === t ? null : t });
  }
  if (lit) {
    if (f.way === "C" && f.narrow) return f.wantL ? setSmall({ side: "left" }) : setLayoutState({ bRight: false });
    return setLayoutState({ bRight: false });
  }
  setLayoutState({ ...tab, bRight: true, ...(inTop(t) || f.crowded || (f.way === "C" && f.low) ? {} : { exportFolded: false }) });
  setSmall({ side: "right", rightOpen: inTop(t) ? "top" : "bottom", ...(!inTop(t) && f.crowded ? { exportForced: true } : {}) });
}
