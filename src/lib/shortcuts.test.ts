import { afterEach, describe, expect, it, vi } from "vitest";
import { useClipEditor } from "../state/clipEditor";
import type { QueueEntry } from "./reviewQueue";
import { BESIDE_APP, SHORTCUTS, dialogOpen, layerOpen, shortcutFor, shortcutKeys, shortcutSections, widgetOwns, type ShortcutScreen } from "./shortcuts";

type Held = { shift?: boolean; ctrl?: boolean; alt?: boolean; meta?: boolean; altGr?: boolean };
const press = (key: string, { shift = false, ctrl = false, alt = false, meta = false, altGr = false }: Held = {}) =>
  ({ key, shiftKey: shift, ctrlKey: ctrl, altKey: alt, metaKey: meta, getModifierState: (name: string) => altGr && name === "AltGraph" }) as KeyboardEvent;
/** The clip editor open, with `selectedWords` words selected. */
const open = (selectedWords = 0, editable = true) => useClipEditor.setState({ entry: { videoId: "aa" } as QueueEntry, selectedWords, editable });
const meaning = (keys: string[], held?: Held) => keys.map((k) => shortcutFor(press(k, held)));

/** The letters of the clip editor and what each does. */
const LETTERS = ["l", "m", "j", "k", "n", "r", "f", "z"];
const DOES = ["clipLoop", "clipMute", "nextUnsure", "prevUnsure", "splitSpeaker", "markReviewed", "clipFollow", "clipZoomWords"];
const TYPES = LETTERS.map(() => "typeOverWord");

afterEach(() => useClipEditor.setState({ entry: null, selectedWords: 0, editable: false }));

describe("the shortcut table while the clip editor is open", () => {
  it("lists its letters in the Clip editor group", () => {
    open();
    const id = shortcutFor(press("m"));
    expect(SHORTCUTS.find((s) => s.id === id)).toMatchObject({ keys: "M / Alt+M", group: "Clip editor" });
  });

  it("leaves the letters to the recording editor while it is closed", () => {
    expect(meaning(["l", "m", "j", "k", "r", "f", "z"])).toEqual(["playForward", "mute", "playBackward", "pause", undefined, "follow", "zoomSelection"]);
    expect(meaning(LETTERS, { alt: true })).toEqual(LETTERS.map(() => undefined));
  });

  it("leaves Ctrl+L to the recording timeline's own loop", () => {
    expect(shortcutFor(press("l", { ctrl: true }))).toBe("loop");
    for (const selected of [0, 1, 2]) {
      open(selected);
      expect(shortcutFor(press("l", { ctrl: true }))).toBe("loop");
    }
  });

  it("opens the next clip with Ctrl+Enter, and the selected word with Enter", () => {
    open(1);
    expect(shortcutFor(press("Enter", { ctrl: true }))).toBe("nextClip");
    expect(shortcutFor(press("Enter"))).toBe("editSelectedWord");
    useClipEditor.setState({ entry: null });
    expect(shortcutFor(press("Enter", { ctrl: true }))).toBeUndefined();
  });
});

describe("a letter in the clip editor", () => {
  it("is a shortcut with no word or several selected", () => {
    for (const selected of [0, 2, 7]) {
      open(selected);
      expect(meaning(LETTERS)).toEqual(DOES);
    }
  });

  it("types over the one selected word", () => {
    open(1);
    expect(meaning(LETTERS)).toEqual(TYPES);
    expect(meaning(["a", "q", "x"])).toEqual(["typeOverWord", "typeOverWord", "typeOverWord"]);
  });

  it("can be any letter of any alphabet, also a capital", () => {
    open(1);
    const letters = ["ä", "ö", "ü", "ß", "é", "ł", "ж", "λ", "語"];
    expect(meaning(letters)).toEqual(letters.map(() => "typeOverWord"));
    expect(meaning(["A", "R", "Ä", "Ö", "Ü", "ẞ"], { shift: true })).toEqual(Array(6).fill("typeOverWord"));
  });

  it("is a shortcut with one word selected that can't be edited now", () => {
    open(1, false);
    expect(meaning(LETTERS)).toEqual(DOES);
    expect(shortcutFor(press("ä"))).toBeUndefined();
  });

  it("does its shortcut with Alt whatever is selected", () => {
    for (const selected of [0, 1, 2]) {
      open(selected);
      expect(meaning(LETTERS, { alt: true })).toEqual(DOES);
    }
    open(1, false);
    expect(meaning(LETTERS, { alt: true })).toEqual(DOES);
  });

  it("is never a shortcut with AltGr, however the system reports it", () => {
    for (const selected of [0, 1, 2]) {
      open(selected);
      expect(meaning(LETTERS, { ctrl: true, alt: true })).not.toEqual(expect.arrayContaining([expect.any(String)]));
      for (const held of [{ altGr: true }, { alt: true, altGr: true }]) {
        const got = meaning(LETTERS, held);
        expect(got.filter((id) => id !== undefined && DOES.includes(id))).toEqual([]);
      }
    }
  });

  it("types with AltGr where that makes a letter", () => {
    open(1);
    expect(shortcutFor(press("ł", { altGr: true }))).toBe("typeOverWord");
  });

  it("doesn't type with Ctrl or Cmd", () => {
    open(1);
    expect(meaning(["a", "j", "z"], { ctrl: true })).toEqual([undefined, undefined, "undoEdit"]);
    expect(meaning(["a", "j"], { meta: true })).toEqual([undefined, undefined]);
  });
});

describe("the other keys of the clip editor with one word selected", () => {
  it("keep their meaning", () => {
    open(1);
    expect(meaning([" ", "1", "9", "0", "+", "-", "Enter", "Delete", "Backspace", "Escape"])).toEqual([
      "clipPlayPause", "moveToSpeaker", "moveToSpeaker", "zoomFit", "zoomIn", "zoomOut", "editSelectedWord", "deleteWords", "deleteWords", "clipEscape",
    ]);
    expect(meaning(["ArrowLeft", "ArrowRight"], { alt: true })).toEqual(["nudgeWords", "nudgeWords"]);
    expect(meaning(["ArrowLeft"], { alt: true, ctrl: true })).toEqual(["nudgeWordEnd"]);
  });

  it("don't type: digits, punctuation and dead keys", () => {
    open(1);
    expect(meaning(["5", "!", "'", "-", "ß1", "Dead", "Shift", "F5", "Unidentified"]).filter((id) => id === "typeOverWord")).toEqual([]);
  });
});

describe("the key a button shows", () => {
  it("is the one that works right now", () => {
    open();
    expect(shortcutKeys("markReviewed")).toBe("R");
    open(1);
    expect(shortcutKeys("markReviewed")).toBe("Alt+R");
    expect(shortcutKeys("clipFollow")).toBe("Alt+F");
    open(1, false);
    expect(shortcutKeys("markReviewed")).toBe("R");
    open(2);
    expect(shortcutKeys("markReviewed")).toBe("R");
  });

  it("stays the same for the others", () => {
    open(1);
    expect(shortcutKeys("nextClip")).toBe("Ctrl+Enter");
    expect(shortcutKeys("clipEscape")).toBe("Esc");
  });
});

describe("the ? overlay's groups", () => {
  const layout = (screen: ShortcutScreen) => {
    const sections = shortcutSections(screen, "");
    return {
      open: sections.filter((s) => s.open).map((s) => s.group),
      folded: sections.filter((s) => !s.open).map((s) => s.group),
      // The open ones come first.
      order: sections.map((s) => s.group),
    };
  };
  const check = (screen: ShortcutScreen, open: string[], folded: string[]) =>
    expect(layout(screen)).toEqual({ open, folded, order: [...open, ...folded] });

  it("starts with the clip editor's in the clip editor", () => {
    check("clipEditor", ["Clip editor", "General"], ["Playback", "Navigation", "Selection", "Highlights", "Timeline"]);
  });

  it("starts with Highlights on the Highlights tab", () => {
    check("highlights", ["Highlights", "Playback", "Navigation", "Selection", "Timeline", "General"], ["Clip editor"]);
  });

  it("folds Highlights and the clip editor on another tab", () => {
    check("recording", ["Playback", "Navigation", "Selection", "Timeline", "General"], ["Highlights", "Clip editor"]);
  });

  it("opens only General with nothing open", () => {
    check("none", ["General"], ["Playback", "Navigation", "Selection", "Highlights", "Timeline", "Clip editor"]);
  });

  it("lists every shortcut on every screen", () => {
    const ids = shortcutSections("none", "").flatMap((s) => s.shortcuts.map((x) => x.id));
    expect([...ids].sort()).toEqual(SHORTCUTS.map((s) => s.id).sort());
  });
});

describe("Ctrl+E in the ? overlay", () => {
  const says = (connected: boolean) =>
    shortcutSections("recording", "ctrl+e", connected)
      .flatMap((s) => s.shortcuts)
      .filter((x) => x.id === "export")
      .map((x) => `${x.keys}: ${x.action}`);

  it("exports and uploads while Fireshare is connected", () => {
    expect(says(true)).toEqual(["Ctrl+E: Export & upload the selection"]);
    expect(shortcutSections("recording", "upload the sel", true)).toHaveLength(1);
  });

  it("only exports while it isn't", () => {
    expect(says(false)).toEqual(["Ctrl+E: Export the selection"]);
    expect(shortcutSections("recording", "upload the sel", false)).toEqual([]);
  });
});

describe("the letters in the ? overlay", () => {
  const rows = () => shortcutSections("clipEditor", "").find((s) => s.group === "Clip editor")?.shortcuts ?? [];

  it("say the rule before the keys it is about", () => {
    const ids = rows().map((x) => x.id);
    expect(rows().find((x) => x.id === "typeOverWord")?.action).toContain("L, M, J, K, N, R, Z and F need Alt then");
    expect(DOES.every((id) => ids.indexOf(id as (typeof ids)[number]) > ids.indexOf("typeOverWord"))).toBe(true);
  });

  it("are listed with and without Alt, whatever is selected", () => {
    open(1);
    expect(DOES.map((id) => rows().find((x) => x.id === id)?.keys)).toEqual(LETTERS.map((l) => `${l.toUpperCase()} / Alt+${l.toUpperCase()}`));
  });
});

describe("searching the ? overlay", () => {
  const found = (query: string, screen: ShortcutScreen = "recording") =>
    shortcutSections(screen, query).flatMap((s) => s.shortcuts.map((x) => x.id));

  it("finds by key", () => {
    expect(found("Ctrl+L")).toEqual(["loop"]);
    expect(found("Ctrl+E")).toEqual(["export", "nextClip"]);
  });

  it("finds by action, in any case", () => {
    expect(found("eXPORT the SELECTION")).toEqual(["export"]);
    expect(found("ctrl+l")).toEqual(["loop"]);
  });

  it("shows matches of folded groups, unfolded, without the groups that have none", () => {
    expect(shortcutSections("none", "mute")).toMatchObject([
      { group: "Playback", open: true, shortcuts: [{ id: "mute" }] },
      { group: "Clip editor", open: true, shortcuts: [{ id: "clipMute" }] },
    ]);
  });

  it("takes a typed hyphen for the minus sign", () => {
    expect(found("-")).toContain("zoomOut");
  });

  it("is empty without a match", () => {
    expect(shortcutSections("recording", "xyzzy")).toEqual([]);
  });
});

describe("Enter on a focused list row", () => {
  class Row {
    hasAttribute = (name: string) => name === "data-row";
    getAttribute = () => null;
    matches = () => false;
  }
  const owns = (held?: Held) => {
    vi.stubGlobal("HTMLElement", Row);
    return widgetOwns(new Row() as unknown as EventTarget, press("Enter", held));
  };
  afterEach(() => vi.unstubAllGlobals());

  it("is the row's", () => {
    expect(owns()).toBe(true);
  });
  it("is Next clip with Ctrl or Cmd", () => {
    expect(owns({ ctrl: true })).toBe(false);
    expect(owns({ meta: true })).toBe(false);
  });
});

describe("what pauses the shortcuts", () => {
  const dialog = { hasAttribute: () => false };
  const sheet = { hasAttribute: (name: string) => name === BESIDE_APP };
  const pausedBy = (...open: { hasAttribute: (name: string) => boolean }[]) => {
    vi.stubGlobal("document", { querySelectorAll: () => open });
    return dialogOpen();
  };
  afterEach(() => vi.unstubAllGlobals());

  it("is an open dialog", () => {
    expect(pausedBy()).toBe(false);
    expect(pausedBy(dialog)).toBe(true);
  });

  it("is not the sheet beside the app, but a dialog over it", () => {
    expect(pausedBy(sheet)).toBe(false);
    expect(pausedBy(sheet, dialog)).toBe(true);
  });
});

describe("what stands on top of a floating panel", () => {
  const sheet = `[${BESIDE_APP}]`;
  // The sheet is the one thing open: a selector finds it unless it leaves it out.
  const withSheet = () => vi.stubGlobal("document", { querySelector: (q: string) => (q.includes(`:not(${sheet})`) ? null : {}) });
  afterEach(() => vi.unstubAllGlobals());

  it("takes the next Esc while it is the sheet", () => {
    withSheet();
    expect(layerOpen()).toBe(true);
  });

  it("leaves a click beside the panel to it, the sheet being beside the app", () => {
    withSheet();
    expect(layerOpen({ besideApp: false })).toBe(false);
  });
});
