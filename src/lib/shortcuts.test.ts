import { afterEach, describe, expect, it, vi } from "vitest";
import { useClipEditor } from "../state/clipEditor";
import { BESIDE_APP, SHORTCUTS, dialogOpen, layerOpen, shortcutFor, shortcutSections, type ShortcutScreen } from "./shortcuts";

const press = (key: string) => ({ key, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false }) as KeyboardEvent;
const open = () =>
  useClipEditor.setState({ entry: { kind: "export", recording: "rec", title: "clip", clipPath: null, exists: false, url: "https://c.example/w/aa", videoId: "aa" } });

afterEach(() => useClipEditor.setState({ entry: null }));

describe("the shortcut table while the clip editor is open", () => {
  it("finds M, listed in the Clip editor group", () => {
    open();
    const id = shortcutFor(press("m"));
    expect(SHORTCUTS.find((s) => s.id === id)).toMatchObject({ keys: "M", group: "Clip editor" });
  });

  it("keeps the meaning of J, K and Enter", () => {
    open();
    expect(["j", "k", "Enter"].map((k) => shortcutFor(press(k)))).toEqual(["nextUnsure", "prevUnsure", "editSelectedWord"]);
  });

  it("leaves M, J and K to the recording editor while it is closed", () => {
    expect(["m", "j", "k"].map((k) => shortcutFor(press(k)))).toEqual(["mute", "playBackward", "pause"]);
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
    shortcutSections("recording", "ctrl+e", connected).flatMap((s) => s.shortcuts.map((x) => `${x.keys}: ${x.action}`));

  it("exports and uploads while Fireshare is connected", () => {
    expect(says(true)).toEqual(["Ctrl+E: Export & upload the selection"]);
    expect(shortcutSections("recording", "upload the sel", true)).toHaveLength(1);
  });

  it("only exports while it isn't", () => {
    expect(says(false)).toEqual(["Ctrl+E: Export the selection"]);
    expect(shortcutSections("recording", "upload the sel", false)).toEqual([]);
  });
});

describe("searching the ? overlay", () => {
  const found = (query: string, screen: ShortcutScreen = "recording") =>
    shortcutSections(screen, query).flatMap((s) => s.shortcuts.map((x) => x.id));

  it("finds by key", () => {
    expect(found("Ctrl+E")).toEqual(["export"]);
  });

  it("finds by action, in any case", () => {
    expect(found("eXPORT the SELECTION")).toEqual(["export"]);
    expect(found("ctrl+e")).toEqual(["export"]);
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
