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
    await playClip(highlight);
    await showClipInFolder(gag);
    expect(mocks.playClip).toHaveBeenCalledWith("rec", highlight);
    expect(mocks.showClipInFolder).toHaveBeenCalledWith("rec", gag);
    expect(toasts()).toEqual([]);

    await copyClip(highlight);
    await copyClip(gag);
    expect(mocks.copyClip.mock.calls).toEqual([["rec", highlight], ["rec", gag]]);
    expect(toasts()).toEqual([{ kind: "info", text: "Clip copied" }, { kind: "info", text: "Video copied" }]);
  });

  it("are an error when they are gone", async () => {
    const text = "The clip of “Ace” is gone or its drive is not connected";
    for (const [name, run] of Object.entries({ playClip, showClipInFolder, copyClip })) {
      useToasts.setState({ toasts: [] });
      mocks[name as keyof typeof mocks].mockResolvedValue({ status: "error", error: { kind: "notFound", message: text } });
      await run(highlight);
      expect(toasts(), name).toEqual([{ kind: "error", text }]);
    }
  });
});
