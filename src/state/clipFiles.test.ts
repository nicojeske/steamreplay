import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ playClip: vi.fn(), showClipInFolder: vi.fn(), copyClip: vi.fn() }));
vi.mock("../bindings", () => ({ commands: mocks }));
vi.mock("@tauri-apps/api/core", () => ({ Channel: class {} }));

import { copyClip, playClip, showClipInFolder } from "./clipFiles";
import { useHighlights } from "./highlights";
import { useToasts } from "./toasts";

const highlight = { kind: "highlight", id: "h1" } as const;
const gag = { kind: "gag", id: "g1" } as const;
const toasts = () => useToasts.getState().toasts.map(({ kind, text }) => ({ kind, text }));

beforeEach(() => {
  for (const m of Object.values(mocks)) m.mockReset().mockResolvedValue({ status: "ok", data: null });
  useToasts.setState({ toasts: [] });
  useHighlights.setState({ id: "rec" });
});

describe("the files of kept highlights and gag videos", () => {
  it("are asked for by highlight or gag; only a copy says that it worked", async () => {
    await playClip(highlight, "Ace");
    await showClipInFolder(gag, "The hat");
    expect(mocks.playClip).toHaveBeenCalledWith("rec", highlight);
    expect(mocks.showClipInFolder).toHaveBeenCalledWith("rec", gag);
    expect(toasts()).toEqual([]);

    await copyClip(highlight, "Ace");
    await copyClip(gag, "The hat");
    expect(mocks.copyClip.mock.calls).toEqual([["rec", highlight], ["rec", gag]]);
    expect(toasts()).toEqual([{ kind: "info", text: "Clip copied" }, { kind: "info", text: "Video copied" }]);
  });

  it("say what could not be done with which one, and why", async () => {
    const error = { kind: "io", message: "The file is gone, or its drive is not connected", details: "/clips/ace.mp4" };
    for (const m of Object.values(mocks)) m.mockResolvedValue({ status: "error", error });
    for (const run of [playClip, showClipInFolder, copyClip]) {
      await run(highlight, "Ace");
      await run(gag, "The hat");
    }
    expect(toasts().map((t) => t.text)).toEqual([
      "Could not play “Ace”: The file is gone, or its drive is not connected.",
      "Could not play the video of “The hat”: The file is gone, or its drive is not connected.",
      "Could not show “Ace” in its folder: The file is gone, or its drive is not connected.",
      "Could not show the video of “The hat” in its folder: The file is gone, or its drive is not connected.",
      "Could not copy “Ace”: The file is gone, or its drive is not connected.",
      "Could not copy the video of “The hat”: The file is gone, or its drive is not connected.",
    ]);
    expect(useToasts.getState().toasts[0]).toMatchObject({ kind: "error", details: "/clips/ace.mp4" });
  });
});
