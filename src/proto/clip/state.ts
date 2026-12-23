// PROTOTYPE (#143), throwaway. Which clip editor layout is on, and its sizes. In memory only.
import { create } from "zustand";

export type ClipVariant = "D" | "A" | "B" | "C";
export const CLIP_VARIANTS: { key: ClipVariant; name: string }[] = [
  { key: "D", name: "Your mix: C with B's clip bar" },
  { key: "A", name: "Same places as a recording" },
  { key: "B", name: "Review desk: one clip after the other" },
  { key: "C", name: "Text first, words get the full width" },
];

type State = {
  variant: ClipVariant;
  /** Where Speakers are named: a panel of their own, or the header of each track. */
  speakers: "panel" | "headers";
  words: "filled" | "tinted";
  /** The left column of B and C; A uses the recording editor's. */
  bLeft: "review" | "library";
  cLeft: "library" | "jobs" | null;
  transcript: boolean;
  speakersPanel: boolean;
  /** Until the user drags it, every track fits. */
  laneH: number | null;
  speakersH: number;
  textW: number;
  /** D: the transcript's share of the width beside the video. */
  textShare: number;
};
const q = new URLSearchParams(location.search).get("clip") as ClipVariant | null;
const start = CLIP_VARIANTS.some((v) => v.key === q) ? q! : "D";
export const useDesk = create<State>(() => ({ variant: start, speakers: start === "A" ? "panel" : "headers", words: "filled", bLeft: "review", cLeft: null, transcript: true, speakersPanel: true, laneH: null, speakersH: 290, textW: 660, textShare: 0.46 }));
export const setDesk = useDesk.setState;
export function setVariant(variant: ClipVariant) {
  history.replaceState(null, "", `?clip=${variant}`);
  setDesk({ variant, speakers: variant === "A" ? "panel" : "headers", laneH: null });
}
