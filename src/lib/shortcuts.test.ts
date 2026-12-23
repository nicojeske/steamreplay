import { afterEach, describe, expect, it } from "vitest";
import { useClipEditor } from "../state/clipEditor";
import { SHORTCUTS, shortcutFor } from "./shortcuts";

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
