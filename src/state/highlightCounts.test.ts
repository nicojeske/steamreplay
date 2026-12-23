import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StatusCounts } from "../bindings";

const mocks = vi.hoisted(() => ({ getHighlightCounts: vi.fn() }));
vi.mock("../bindings", () => ({ commands: mocks }));

const { loadHighlightCounts, useHighlightCounts } = await import("./highlightCounts");

const counts = (suggested: number, kept = 0): StatusCounts => ({ suggested, kept, ignored: 0 });
const answer = (data: Record<string, StatusCounts>) => ({ status: "ok", data });

beforeEach(() => {
  mocks.getHighlightCounts.mockReset();
  useHighlightCounts.setState({ counts: {} });
});

describe("loadHighlightCounts", () => {
  it("reads the counts of the recordings asked for and leaves the others", async () => {
    mocks.getHighlightCounts.mockResolvedValue(answer({ a: counts(2), b: counts(0, 1) }));
    await loadHighlightCounts(["a", "b"]);
    mocks.getHighlightCounts.mockResolvedValue(answer({ a: counts(1, 1) }));
    await loadHighlightCounts(["a"]);
    expect(useHighlightCounts.getState().counts).toEqual({ a: counts(1, 1), b: counts(0, 1) });
  });

  it("drops the counts of a recording that has none any more", async () => {
    mocks.getHighlightCounts.mockResolvedValue(answer({ a: counts(2) }));
    await loadHighlightCounts(["a"]);
    mocks.getHighlightCounts.mockResolvedValue(answer({}));
    await loadHighlightCounts(["a"]);
    expect(useHighlightCounts.getState().counts).toEqual({});
  });

  it("drops an answer that a newer read of the recording has overtaken", async () => {
    let late!: (v: unknown) => void;
    mocks.getHighlightCounts.mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
    const all = loadHighlightCounts(["a", "b"]);
    mocks.getHighlightCounts.mockResolvedValue(answer({ a: counts(0, 2) }));
    await loadHighlightCounts(["a"]);
    late(answer({ a: counts(2), b: counts(3) }));
    await all;
    expect(useHighlightCounts.getState().counts).toEqual({ a: counts(0, 2), b: counts(3) });
  });

  it("keeps what is shown when the read fails", async () => {
    mocks.getHighlightCounts.mockResolvedValue(answer({ a: counts(2) }));
    await loadHighlightCounts(["a"]);
    mocks.getHighlightCounts.mockRejectedValue(new Error("gone"));
    await loadHighlightCounts(["a"]);
    expect(useHighlightCounts.getState().counts).toEqual({ a: counts(2) });
  });
});
