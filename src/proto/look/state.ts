// PROTOTYPE (#142), throwaway. Which look is on. Everything is a data attribute on <html> that `look.css` reads.
import { create } from "zustand";

export type LookKey = "D" | "A" | "B" | "C" | "0";
export const LOOKS: { key: LookKey; name: string }[] = [
  { key: "D", name: "Your pick: A with C's blocks" },
  { key: "A", name: "Outlined, like the reference" },
  { key: "B", name: "Soft and filled" },
  { key: "C", name: "Flat, colour only for content" },
  { key: "0", name: "Rough look of the last round" },
];
export const FONTS = { inter: "Inter", source: "Source Sans 3", plex: "IBM Plex Sans", system: "the system's" } as const;
export const GREYS = { neutral: "neutral", blue: "blue-grey" } as const;
export const COLOURS = { sorted: "sorted out", today: "as today" } as const;
export const DENSITY = { compact: "compact", regular: "roomy" } as const;

export const GLOW = { colour: "the recording's colour", picture: "its picture, blurred", panels: "also through the panels", off: "off" } as const;

type State = { glow: keyof typeof GLOW; look: LookKey; font: keyof typeof FONTS; greys: keyof typeof GREYS; colours: keyof typeof COLOURS; density: keyof typeof DENSITY; sheet: boolean };
const q = new URLSearchParams(location.search).get("look") as LookKey | null;
export const useLook = create<State>(() => ({ look: LOOKS.some((l) => l.key === q) ? q! : "D", glow: "panels", font: "plex", greys: "neutral", colours: "sorted", density: "compact", sheet: false }));

function apply(s: State) {
  const d = document.documentElement.dataset;
  for (const k of ["look", "font", "greys", "colours", "density"] as const) {
    if (s.look === "0") delete d[k];
    else d[k] = k === "look" && s.look === "D" ? "A" : s[k];
  }
  d.glow = s.look === "0" ? "off" : s.glow;
  if (s.look === "C" || s.look === "D") d.blocks = "bright";
  else delete d.blocks;
}
apply(useLook.getState());
useLook.subscribe(apply);

export function setLook(look: LookKey) {
  history.replaceState(null, "", `?look=${look}`);
  useLook.setState({ look });
}
/** The next value of one of the switches. */
export function cycle<K extends "font" | "greys" | "colours" | "density" | "glow">(key: K, values: object) {
  const keys = Object.keys(values) as State[K][];
  useLook.setState((s) => ({ [key]: keys[(keys.indexOf(s[key]) + 1) % keys.length] }) as Partial<State>);
}
