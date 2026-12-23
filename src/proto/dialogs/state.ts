// PROTOTYPE (#150), throwaway. Where settings, upload, approve picker, shortcuts, the leave question and toasts live.
//   D  The chosen mix.
// Three sets, via `?dialogs=` or the yellow bar; each piece can also be switched alone.
//   A  Dialogs stay dialogs: in the middle over a dark layer; the picker in its row; toasts over the video.
//   B  Part of the window: settings fill it, upload takes the Export panel, toasts are a line in the status bar.
//   C  Where you clicked: popovers beside the button or row, sheets from the right, toasts hang from the top bar.
import { create } from "zustand";

export const OPTIONS = {
  settings: { dialog: "dialog", page: "fills the window", sheet: "sheet at the right" },
  upload: { dialog: "dialog", panel: "in the Export panel", popover: "beside the button" },
  approve: { steps: "in the row, step by step", form: "in the row, all at once", popover: "beside the row" },
  shortcuts: { dialog: "dialog", sheet: "sheet, app stays usable" },
  leave: { dialog: "dialog", popover: "under the clip bar" },
  toasts: { video: "over the video", status: "line in the status bar", top: "under the top bar" },
  pop: { solid: "solid", glass: "see-through" },
} as const;
type Options = typeof OPTIONS;
export type Places = { [K in keyof Options]: keyof Options[K] };
export type SetKey = "D" | "A" | "B" | "C";
export const SETS: { key: SetKey; name: string; places: Places }[] = [
  { key: "D", name: "The chosen mix", places: { settings: "dialog", upload: "dialog", approve: "form", shortcuts: "sheet", leave: "dialog", toasts: "video", pop: "glass" } },
  { key: "A", name: "Dialogs stay dialogs", places: { settings: "dialog", upload: "dialog", approve: "steps", shortcuts: "dialog", leave: "dialog", toasts: "video", pop: "solid" } },
  { key: "B", name: "Part of the window", places: { settings: "page", upload: "panel", approve: "form", shortcuts: "sheet", leave: "popover", toasts: "status", pop: "solid" } },
  { key: "C", name: "Where you clicked", places: { settings: "sheet", upload: "popover", approve: "popover", shortcuts: "sheet", leave: "popover", toasts: "top", pop: "glass" } },
];

const q = new URLSearchParams(location.search).get("dialogs");
const first = SETS.find((s) => s.key === q) ?? SETS[0];
/** `host`: an Export panel is there to take the upload form. */
export const usePlaces = create<Places & { set: SetKey; host: boolean }>(() => ({ ...first.places, set: first.key, host: false }));

const paint = (s: Places) => { document.documentElement.dataset.pop = s.pop; };
paint(usePlaces.getState());
usePlaces.subscribe(paint);

export function pickSet(d: number) {
  const i = SETS.findIndex((s) => s.key === usePlaces.getState().set);
  const next = SETS[(i + d + SETS.length) % SETS.length];
  history.replaceState(null, "", `?dialogs=${next.key}`);
  usePlaces.setState({ ...next.places, set: next.key });
}
export function cyclePlace(k: keyof Places) {
  const keys = Object.keys(OPTIONS[k]);
  const now = usePlaces.getState()[k] as string;
  usePlaces.setState({ [k]: keys[(keys.indexOf(now) + 1) % keys.length] } as Partial<Places>);
}

/** The button or row pressed last: what a popover opens beside. */
let pressed: { el: Element; at: number } | null = null;
window.addEventListener("pointerdown", (e) => { if (e.target instanceof Element && !e.target.closest(".pl-switcher")) pressed = { el: e.target, at: performance.now() }; }, true);

/** Places a box of `width` beside the panel that was just clicked in, else beside the Export panel. */
export function besidePanel(width: number): React.CSSProperties {
  const recent = pressed && performance.now() - pressed.at < 1500 && pressed.el.isConnected ? pressed.el : null;
  const from = recent?.closest(".pl-panel") ? recent : document.querySelector(".export-actions .btn-primary, .is-folded .btn-primary");
  const panel = from?.closest(".pl-panel");
  if (!from || !panel) return { left: "50%", top: "50%", transform: "translate(-50%, -50%)", width };
  const p = panel.getBoundingClientRect();
  const b = from.getBoundingClientRect();
  const left = p.left > window.innerWidth / 2 ? p.left - width - 6 : p.right + 6;
  return { left: Math.max(6, Math.min(left, window.innerWidth - width - 6)), top: "auto", bottom: Math.max(31, Math.min(window.innerHeight - b.bottom - 8, window.innerHeight - 400)), transform: "none", width };
}
