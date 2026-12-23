// PROTOTYPE (#151), throwaway. How the light theme follows from the dark look (#142, D). `?light=` or the yellow bar.
//   A  (chosen) White panels: the dark look turned round. White panels on a grey ground, controls with a line and no fill.
//   B  Grey panels: only what you type in, press or read a timeline on is white; the panels are light grey on a darker ground.
//   C  Dark stage: panels as in A, but the player and the timeline stay as they are in dark.
//   dark  The dark look, to compare.
import { create } from "zustand";
import { useUi } from "../../state/ui";
import { useLook } from "../look/state";

export type LightKey = "A" | "B" | "C" | "dark";
export const LIGHTS: { key: LightKey; name: string }[] = [
  { key: "A", name: "White panels" },
  { key: "B", name: "Grey panels, white fields" },
  { key: "C", name: "White panels, dark player and timeline" },
  { key: "dark", name: "The dark look, to compare" },
];
export const SWITCHES = {
  glow: { panels: "through the panels", picture: "on the ground only", off: "off" },
  kept: { bright: "bright, dark text", deep: "deep, white text" },
  head: { black: "black", red: "red" },
  veil: { dark: "dark", white: "white" },
} as const;
type Switches = typeof SWITCHES;
type State = { light: LightKey } & { [K in keyof Switches]: keyof Switches[K] };

const q = new URLSearchParams(location.search).get("light") as LightKey | null;
export const useLight = create<State>(() => ({ light: LIGHTS.some((l) => l.key === q) ? q! : "A", glow: "panels", kept: "bright", head: "black", veil: "dark" }));

function apply(s: State) {
  const d = document.documentElement.dataset;
  if (s.light === "dark") for (const k of ["light", "kept", "head", "veil"]) delete d[k];
  else Object.assign(d, { light: s.light, kept: s.kept, head: s.head, veil: s.veil });
  useUi.getState().set({ theme: s.light === "dark" ? "dark" : "light" });
  // Also makes the canvases read the colours again.
  requestAnimationFrame(() => useLook.setState({ glow: s.glow }));
}
apply(useLight.getState());
useLight.subscribe(apply);

export function stepLight(dir: number) {
  const i = LIGHTS.findIndex((l) => l.key === useLight.getState().light);
  const light = LIGHTS[(i + dir + LIGHTS.length) % LIGHTS.length].key;
  history.replaceState(null, "", `?light=${light}`);
  useLight.setState({ light });
}
export function cycleLight(k: keyof Switches) {
  const keys = Object.keys(SWITCHES[k]);
  useLight.setState((s) => ({ [k]: keys[(keys.indexOf(s[k]) + 1) % keys.length] }) as Partial<State>);
}
