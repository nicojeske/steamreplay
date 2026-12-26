import { useEffect, useRef } from "react";
import { useClipEditor } from "../state/clipEditor";
import { useUi, type TopTab } from "../state/ui";

export type ShortcutGroup = "Playback" | "Navigation" | "Selection" | "Highlights" | "Timeline" | "Clip editor" | "General";

type Match = (e: KeyboardEvent) => boolean;

const mods = (e: KeyboardEvent) => e.ctrlKey || e.altKey || e.metaKey;
/** A letter or symbol without modifiers. Matched by `e.key`, so other layouts (German QWERTZ) work. */
const plain = (key: string, shift = false): Match => (e) => !mods(e) && e.shiftKey === shift && e.key.toLowerCase() === key;
const ctrl = (key: string): Match => (e) =>
  (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === key;
/** Ctrl/Cmd+Shift+Z, or Ctrl+Y. */
const redoKeys: Match = (e) => {
  if (e.altKey || !(e.ctrlKey || e.metaKey)) return false;
  const k = e.key.toLowerCase();
  return e.shiftKey ? k === "z" : e.ctrlKey && !e.metaKey && k === "y";
};
/** Alt+← or Alt+→, Shift allowed; with `withCtrl` only Alt+Ctrl+←/→, else only without Ctrl. Never Cmd. */
const altArrow = (withCtrl: boolean): Match => (e) =>
  e.altKey && !e.metaKey && e.ctrlKey === withCtrl && (e.key === "ArrowLeft" || e.key === "ArrowRight");
/** Delete or Backspace, without Ctrl/Alt/Cmd. */
const deleteKeys: Match = (e) => !mods(e) && (e.key === "Delete" || e.key === "Backspace");
/** Ignores Shift: `?` and `+` need it on some layouts. */
const symbol = (...keys: string[]): Match => (e) => !mods(e) && keys.includes(e.key);

/** Keys that only count on Highlights rather than Moments, also while the right column is closed; listed before the same keys of the Moments tab. */
const onHighlights = (m: Match): Match => (e) => useUi.getState().topTab === "highlights" && m(e);

/** Keys that only count while the clip editor is open; listed before the same keys of the recording editor. */
const inClipEditor = (m: Match): Match => (e) => useClipEditor.getState().entry !== null && m(e);

/** AltGr, which types a character, wherever it doesn't already arrive as Ctrl+Alt. */
const altGr = (e: KeyboardEvent) => e.getModifierState("AltGraph");

/** Exactly one word is selected in the clip editor and can be edited: letters are its text then, not shortcuts. */
const typesOverWord = ({ entry, selectedWords, editable }: { entry: unknown; selectedWords: number; editable: boolean }) =>
  entry !== null && selectedWords === 1 && editable;

/** A single letter of any alphabet, Shift allowed. */
const anyLetter: Match = (e) => !mods(e) && /^\p{L}$/u.test(e.key);

/**
 * A letter shortcut of the clip editor. With Alt it always works. Without, the letter types over the one
 * selected word (`typeOverWord`, which stands before these), so it only gets here while there is none.
 */
const clipLetter = (letter: string) => ({
  keys: `${letter} / Alt+${letter}`,
  letter,
  group: "Clip editor" as const,
  match: inClipEditor((e) => !e.ctrlKey && !e.metaKey && !e.shiftKey && !altGr(e) && e.key.toUpperCase() === letter),
});

/** A digit 1–9 without Ctrl/Alt/Cmd; Shift allowed, as layouts like AZERTY need it for digits. */
const digit: Match = (e) => !mods(e) && /^[1-9]$/.test(e.key);

/** Never matches: a shortcut listed for the `?` overlay whose keys a widget handles itself. */
const widgetKeys: Match = () => false;

type Def = {
  id: string;
  keys: string;
  action: string;
  group: ShortcutGroup;
  match: Match;
  /** A letter that needs Alt while one word is selected (`clipLetter`). */
  letter?: string;
};

const DEFS = [
  { id: "clipPlayPause", keys: "Space", action: "Play / pause the clip", group: "Clip editor", match: inClipEditor(plain(" ")) },
  { id: "typeOverWord", keys: "Any letter", action: "With one word selected: type over its text, on its track or in the transcript", group: "Clip editor", match: (e) => typesOverWord(useClipEditor.getState()) && anyLetter(e) },
  { id: "clipLoop", action: "Loop the selected words on / off: they repeat with a short silence, also while you change them", ...clipLetter("L") },
  { id: "clipMute", action: "Mute / unmute", ...clipLetter("M") },
  { id: "nextUnsure", action: "Next unsure word: select it and seek to just before it", ...clipLetter("J") },
  { id: "prevUnsure", action: "Previous unsure word", ...clipLetter("K") },
  { id: "moveToSpeaker", keys: "1–9", action: "Move the selected words to Speaker n", group: "Clip editor", match: inClipEditor(digit) },
  { id: "splitSpeaker", action: "Split the selected words into a new Speaker", ...clipLetter("N") },
  { id: "markReviewed", action: "Mark reviewed", ...clipLetter("R") },
  { id: "nextClip", keys: "Ctrl+Enter", action: "Next clip, once this one is reviewed", group: "Clip editor", match: inClipEditor(ctrl("enter")) },
  { id: "undoEdit", keys: "Ctrl+Z", action: "Undo the last edit of this session (saved like any edit)", group: "Clip editor", match: inClipEditor(ctrl("z")) },
  { id: "redoEdit", keys: "Ctrl+Shift+Z / Ctrl+Y", action: "Redo the edit an undo took back (saved like any edit)", group: "Clip editor", match: inClipEditor(redoKeys) },
  { id: "nudgeWords", keys: "Alt+← / Alt+→", action: "Nudge the selected words 10 ms (with Shift 50 ms); a run of nudges is one undo step", group: "Clip editor", match: inClipEditor(altArrow(false)) },
  { id: "nudgeWordEnd", keys: "Alt+Ctrl+← / Alt+Ctrl+→", action: "Nudge only the end of the selected word (with Shift 50 ms); several neighbouring words of one Speaker stretch together", group: "Clip editor", match: inClipEditor(altArrow(true)) },
  { id: "editSelectedWord", keys: "Enter", action: "Edit the one selected word's text, in the transcript or on its track, wherever it was selected", group: "Clip editor", match: inClipEditor(plain("enter")) },
  { id: "deleteWords", keys: "Delete / Backspace", action: "Delete the selected words (one undo step)", group: "Clip editor", match: inClipEditor(deleteKeys) },
  { id: "clipEscape", keys: "Esc", action: "Clear the selection; with none, close the editor", group: "Clip editor", match: inClipEditor(plain("escape")) },
  { id: "clipZoom", keys: "+ / −", action: "Zoom the tracks in / out", group: "Clip editor", match: widgetKeys },
  { id: "clipFit", keys: "0", action: "Show the whole Clip", group: "Clip editor", match: widgetKeys },
  { id: "clipZoomWords", action: "Zoom to the selected words, else to the word at the playhead; again: back to the view before", ...clipLetter("Z") },
  { id: "clipFollow", action: "Follow the playhead on / off", ...clipLetter("F") },
  { id: "laneWheel", keys: "Wheel / Shift+wheel", action: "Zoom the tracks around the pointer / pan them", group: "Clip editor", match: widgetKeys },
  { id: "laneDraw", keys: "Drag on a Speaker's track", action: "Draw a word for that Speaker, then type it (a short drag only seeks)", group: "Clip editor", match: widgetKeys },
  { id: "laneDrag", keys: "Drag a word", action: "Move it in time and to another Speaker (onto Add Speaker: a new one); a selection moves together", group: "Clip editor", match: widgetKeys },
  { id: "laneEdges", keys: "Drag a word's edge", action: "Retime that edge; the outer edge of several selected words stretches them together", group: "Clip editor", match: widgetKeys },
  { id: "laneBoundary", keys: "Drag a turn boundary", action: "Move words across it", group: "Clip editor", match: widgetKeys },
  { id: "laneMarquee", keys: "Shift+drag", action: "Select the words a rectangle touches", group: "Clip editor", match: widgetKeys },
  { id: "laneToggle", keys: "Shift+click", action: "Add a word to the selection or take it out", group: "Clip editor", match: widgetKeys },
  { id: "laneDoubleClick", keys: "Double-click a word", action: "Edit its text, on its track or in the transcript", group: "Clip editor", match: widgetKeys },
  { id: "laneRightClick", keys: "Right-click", action: "Menu on a word, a selection or empty row space: Edit text, Delete, Move to Speaker, Insert word after, Play these words, Add word here", group: "Clip editor", match: widgetKeys },
  { id: "editWord", keys: "Enter", action: "In a word's field: save it (empty deletes it, extra words are inserted after it); Tab / Shift+Tab: the next / previous word; Esc cancels", group: "Clip editor", match: widgetKeys },
  { id: "playPause", keys: "Space", action: "Play / pause", group: "Playback", match: plain(" ") },
  { id: "pause", keys: "K", action: "Pause", group: "Playback", match: plain("k") },
  { id: "playForward", keys: "L", action: "Play; again for faster (1×, 2×, 4×)", group: "Playback", match: plain("l") },
  { id: "playBackward", keys: "J", action: "Play backwards; again for faster", group: "Playback", match: plain("j") },
  { id: "mute", keys: "M", action: "Mute / unmute", group: "Playback", match: plain("m") },
  { id: "back1", keys: "←", action: "Back 1 s", group: "Navigation", match: plain("arrowleft") },
  { id: "forward1", keys: "→", action: "Forward 1 s", group: "Navigation", match: plain("arrowright") },
  { id: "back5", keys: "Shift+←", action: "Back 5 s", group: "Navigation", match: plain("arrowleft", true) },
  { id: "forward5", keys: "Shift+→", action: "Forward 5 s", group: "Navigation", match: plain("arrowright", true) },
  { id: "prevFrame", keys: ",", action: "Previous frame", group: "Navigation", match: symbol(",") },
  { id: "nextFrame", keys: ".", action: "Next frame", group: "Navigation", match: symbol(".") },
  { id: "nextHighlight", keys: "N", action: "Next suggestion (Highlights tab)", group: "Navigation", match: onHighlights(plain("n")) },
  { id: "prevHighlight", keys: "P", action: "Previous suggestion (Highlights tab)", group: "Navigation", match: onHighlights(plain("p")) },
  { id: "nextSpike", keys: "N", action: "Next moment by rank", group: "Navigation", match: plain("n") },
  { id: "prevSpike", keys: "P", action: "Previous moment by rank", group: "Navigation", match: plain("p") },
  { id: "nextSpikeTime", keys: "Shift+N", action: "Next moment in time", group: "Navigation", match: plain("n", true) },
  { id: "prevSpikeTime", keys: "Shift+P", action: "Previous moment in time", group: "Navigation", match: plain("p", true) },
  { id: "setIn", keys: "I", action: "Set the in point at the playhead", group: "Selection", match: plain("i") },
  { id: "setOut", keys: "O", action: "Set the out point at the playhead", group: "Selection", match: plain("o") },
  { id: "selectSpike", keys: "S", action: "Select the current moment", group: "Selection", match: plain("s") },
  { id: "cut", keys: "C", action: "Cut a part out of the selection (the suggestion's or your own): mark one end at the playhead, then the other", group: "Selection", match: plain("c") },
  { id: "undoCut", keys: "Ctrl+Z", action: "Undo the last cut, drop or merge, or a suggestion's last trim or Original range", group: "Selection", match: ctrl("z") },
  { id: "redoCut", keys: "Ctrl+Shift+Z / Ctrl+Y", action: "Redo it", group: "Selection", match: redoKeys },
  { id: "clearSelection", keys: "Esc", action: "Cancel a half-made cut; with none, clear the selection", group: "Selection", match: plain("escape") },
  { id: "loop", keys: "Ctrl+L", action: "Loop playback inside the selection", group: "Selection", match: ctrl("l") },
  { id: "export", keys: "Ctrl+E", action: "Export the selection", group: "Selection", match: ctrl("e") },
  { id: "exportFromName", keys: "Enter", action: "In the clip's Name: the same as the main export button", group: "Selection", match: widgetKeys },
  { id: "approveHighlight", keys: "A", action: "Approve the selected suggestion with the selection as its range (Highlights tab)", group: "Highlights", match: onHighlights(plain("a")) },
  { id: "ignoreHighlight", keys: "X", action: "Ignore the selected suggestion (Highlights tab)", group: "Highlights", match: onHighlights(plain("x")) },
  { id: "pickerNext", keys: "Enter", action: "In the approve picker: from the title to the people, then to the game if it is asked, then approve", group: "Highlights", match: widgetKeys },
  { id: "pickerPeople", keys: "1–9", action: "In the approve picker and the upload dialog: toggle the person with that number", group: "Highlights", match: widgetKeys },
  { id: "pickerFields", keys: "Tab / Shift+Tab", action: "In the approve picker: the next / previous field or button", group: "Highlights", match: widgetKeys },
  { id: "pickerCancel", keys: "Esc", action: "In the approve picker: cancel", group: "Highlights", match: widgetKeys },
  { id: "zoomIn", keys: "+", action: "Zoom in", group: "Timeline", match: symbol("+", "=") },
  { id: "zoomOut", keys: "−", action: "Zoom out", group: "Timeline", match: symbol("-") },
  { id: "zoomFit", keys: "0", action: "Show the whole recording or Clip", group: "Timeline", match: symbol("0") },
  { id: "zoomSelection", keys: "Z", action: "Zoom to the selection", group: "Timeline", match: plain("z") },
  { id: "follow", keys: "F", action: "Follow the playhead on / off", group: "Timeline", match: plain("f") },
  { id: "library", keys: "Ctrl+B", action: "Show / hide the Library", group: "General", match: ctrl("b") },
  { id: "settings", keys: "Ctrl+,", action: "Settings", group: "General", match: ctrl(",") },
  { id: "shortcuts", keys: "?", action: "Keyboard shortcuts", group: "General", match: symbol("?") },
] as const satisfies readonly Def[];

export type ShortcutId = (typeof DEFS)[number]["id"];

/** The letters of `clipLetter`, as a sentence says them: "M, J and K". */
const clipLetters = (DEFS as readonly Def[]).flatMap((d) => d.letter ?? []);
const lettersThatNeedAlt = `${clipLetters.slice(0, -1).join(", ")} and ${clipLetters[clipLetters.length - 1]}`;

/** Every shortcut, for the `?` overlay and the tooltips. The handlers register with `useShortcut`. */
export const SHORTCUTS: readonly { id: ShortcutId; keys: string; action: string; group: ShortcutGroup }[] = DEFS.map((d) =>
  d.id === "typeOverWord" ? { ...d, action: `${d.action}. ${lettersThatNeedAlt} need Alt then` } : d,
);

const SHORTCUT_GROUPS: ShortcutGroup[] = ["Playback", "Navigation", "Selection", "Highlights", "Timeline", "Clip editor", "General"];

/** What is on screen: the clip editor, a recording (on Highlights or on Moments) or neither. */
export type ShortcutScreen = "clipEditor" | "highlights" | "recording" | "none";

export function shortcutScreen(at: { inClipEditor: boolean; recordingOpen: boolean; topTab: TopTab }): ShortcutScreen {
  if (at.inClipEditor) return "clipEditor";
  if (!at.recordingOpen) return "none";
  return at.topTab === "highlights" ? "highlights" : "recording";
}

/** The groups that apply on each screen, the screen's own first. */
const SCREEN_GROUPS: Record<ShortcutScreen, ShortcutGroup[]> = {
  clipEditor: ["Clip editor", "General"],
  highlights: ["Highlights", "Playback", "Navigation", "Selection", "Timeline", "General"],
  recording: ["Playback", "Navigation", "Selection", "Timeline", "General"],
  none: ["General"],
};

/** Keys and actions as they are searched: any case, and a typed hyphen for the minus sign. */
const searchable = (text: string) => text.toLowerCase().replace(/−/g, "-");

/** What Ctrl+E does while Fireshare is connected: it follows the main export button (`exportMain`). */
const EXPORT_CONNECTED = "Export & upload the selection";

/**
 * The `?` overlay's groups for `screen`: those that apply first and `open`, the rest folded. A search
 * keeps the shortcuts whose key or action holds `query`, and opens every group that has one.
 * `connected`: Fireshare is.
 */
export function shortcutSections(screen: ShortcutScreen, query: string, connected = false) {
  const applies = SCREEN_GROUPS[screen];
  const q = searchable(query.trim());
  const all = SHORTCUTS.map((s) => (connected && s.id === "export" ? { ...s, action: EXPORT_CONNECTED } : s));
  return [...applies, ...SHORTCUT_GROUPS.filter((g) => !applies.includes(g))]
    .map((group) => ({
      group,
      open: q !== "" || applies.includes(group),
      shortcuts: all.filter((s) => s.group === group && (searchable(s.keys).includes(q) || searchable(s.action).includes(q))),
    }))
    .filter((s) => s.shortcuts.length > 0);
}

/** The shortcut `e` stands for right now: the first of the table that matches. */
export function shortcutFor(e: KeyboardEvent): ShortcutId | undefined {
  return DEFS.find((d) => d.match(e))?.id;
}

const keysOf = (id: ShortcutId, needAlt: boolean): string => {
  const def: Def | undefined = DEFS.find((d) => d.id === id);
  if (!def?.letter) return def?.keys ?? "";
  return needAlt ? `Alt+${def.letter}` : def.letter;
};

/** The keys for `id` that work right now: a letter of the clip editor needs Alt while one word is selected. */
export const shortcutKeys = (id: ShortcutId): string => keysOf(id, typesOverWord(useClipEditor.getState()));

/** `shortcutKeys` for a component that stays on screen while the selection changes. */
export const useShortcutKeys = (id: ShortcutId): string => keysOf(id, useClipEditor(typesOverWord));

/** True while the user types into a form field, so shortcuts stay out of the way. */
export function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

/** Marks an open dialog that leaves the app usable beside it (`Sheet`), so the shortcuts go on. */
export const BESIDE_APP = "data-beside-app";

/** True while a dialog or popover is open that pauses the page's shortcuts. */
export function dialogOpen(): boolean {
  const open = document.querySelectorAll('dialog[open], [role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]');
  return [...open].some((dialog) => !dialog.hasAttribute(BESIDE_APP));
}

/**
 * True while something is open that the next Esc closes: a dialog, a popover, a menu or a `Sheet`.
 * A click is the app's also beside a `Sheet`: `besideApp: false` leaves it out.
 */
export function layerOpen({ besideApp = true } = {}): boolean {
  const open = ['[role="dialog"]', '[role="alertdialog"]', '[role="menu"]'].map((role) => `${role}[data-state="open"]`);
  return document.querySelector(open.map((one) => (besideApp ? one : `${one}:not([${BESIDE_APP}])`)).join(", ")) !== null;
}

const ACTIVATE = [" ", "Enter"];
const ARROWS = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"];

/** A card or list row, which is clicked like a button but leaves Space and ←/→ to the player. */
const isRow = (target: EventTarget | null) => target instanceof HTMLElement && target.hasAttribute("data-row");

/** The element that got the focus by the mouse, while it keeps it. WebKit's `:focus-visible` can't tell: any key pressed later sets it. */
let clicked: EventTarget | null = null;
let pointing = false;

/**
 * Keys a focused widget handles itself: a focused slider owns the arrows, a button focused with
 * the keyboard owns Space. A tab that was just clicked does not, so Space still plays.
 * Enter is a button's or link's only if it was reached with the keyboard, and never with Ctrl.
 * A card or list row (`data-row`) owns Enter alone, however it got the focus; not Ctrl+Enter.
 */
export function widgetOwns(target: EventTarget | null, { key, ctrlKey, metaKey }: KeyboardEvent): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (isRow(target)) return key === "Enter" && !ctrlKey && !metaKey;
  if (key === "Enter" && (target === clicked || ctrlKey || metaKey)) return false;
  const role = target.getAttribute("role");
  if (role === "slider" || role === "separator") return ARROWS.includes(key);
  if (!target.matches(":focus-visible")) return false;
  if (role === "tab" || role === "radio" || role === "option" || role === "menuitem" || role === "menuitemradio") {
    return ACTIVATE.includes(key) || ARROWS.includes(key);
  }
  if (target.matches("button, a[href], summary, [role=switch], [role=checkbox], [role=button]")) {
    return ACTIVATE.includes(key);
  }
  return false;
}

/** `false`: the handler did not act, the key does its usual thing. */
type Handler = (e: KeyboardEvent) => boolean | void;

const handlers = new Map<ShortcutId, Handler[]>();

function onKeyDown(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing || isTyping(e.target) || dialogOpen()) return;
  // On a card or row, Space never scrolls its list, also while there is nothing to play.
  if (e.key === " " && isRow(e.target)) e.preventDefault();
  const id = shortcutFor(e);
  if (!id || widgetOwns(e.target, e)) return;
  const list = handlers.get(id);
  const handler = list?.[list.length - 1];
  if (!handler || handler(e) === false) return;
  e.preventDefault();
  spaceHandled = e.key === " ";
}

/** A mouse-focused button would also "click" on the keyup of a Space that played the video. */
let spaceHandled = false;
function onKeyUp(e: KeyboardEvent) {
  if (e.key !== " " || !spaceHandled) return;
  spaceHandled = false;
  e.preventDefault();
}

if (typeof window !== "undefined") {
  // Before any handler of the page moves the focus.
  window.addEventListener("pointerdown", () => (pointing = true), true);
  window.addEventListener("keydown", () => (pointing = false), true);
  window.addEventListener("focusin", (e) => (clicked = pointing ? e.target : null), true);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
}

/** Runs `handler` for the shortcut while the component is mounted. The last one registered wins. */
export function useShortcut(id: ShortcutId, handler: Handler, enabled = true) {
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  useEffect(() => {
    if (!enabled) return;
    const h: Handler = (e) => ref.current(e);
    handlers.set(id, [...(handlers.get(id) ?? []), h]);
    return () => {
      handlers.set(id, (handlers.get(id) ?? []).filter((x) => x !== h));
    };
  }, [id, enabled]);
}
