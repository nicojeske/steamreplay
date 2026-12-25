// PROTOTYPE, throwaway. Which way of showing small words is on. In memory, and in the address for a reload.
import { create } from "zustand";
import { setRowH } from "../../lib/laneGeometry";

export type Way = "A" | "B" | "C" | "0";
export const WAYS: { key: Way; name: string }[] = [
  { key: "A", name: "Label outside the block" },
  { key: "B", name: "Bubble on one word" },
  { key: "C", name: "Text runs past the block" },
  { key: "0", name: "As today" },
];
/** A's rows have a line for labels above and below the blocks. */
const ROW: Record<Way, number> = { A: 58, B: 34, C: 34, "0": 34 };

const asked = new URLSearchParams(location.search).get("words") as Way | null;
const first = WAYS.some((w) => w.key === asked) ? asked! : "A";
setRowH(ROW[first]);

/** `count`: of the words in view, how many can be read in full; `null` while zoomed out to the turns' text. */
export const useSmallWords = create<{ way: Way; count: { read: number; all: number } | null; pxPerSecond: number }>(() => ({ way: first, count: null, pxPerSecond: 0 }));

export function setWay(way: Way) {
  setRowH(ROW[way]);
  history.replaceState(null, "", `?words=${way}`);
  useSmallWords.setState({ way });
}

export function step(by: number) {
  const i = WAYS.findIndex((w) => w.key === useSmallWords.getState().way);
  setWay(WAYS[(i + by + WAYS.length) % WAYS.length].key);
}
