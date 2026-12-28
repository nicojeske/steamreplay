import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StatusCounts } from "../bindings";

const mocks = vi.hoisted(() => ({ getSession: vi.fn(), getHighlights: vi.fn(), getHighlightCounts: vi.fn() }));
vi.mock("../bindings", () => ({ commands: mocks }));

const { useHighlightCounts } = await import("./highlightCounts");
const { readRecording } = await import("./openRecording");
const { shownPanels } = await import("./panels");
const { useUi } = await import("./ui");
const { useView } = await import("./view");

const counts = (c: Partial<StatusCounts>): StatusCounts => ({ suggested: 0, kept: 0, ignored: 0, ...c });
const tab = () => useUi.getState().topTab;

/** Opens recording `id` as `App` does, or reads it again if it is the open one. */
const open = async (id: string) => (await readRecording(id)).show();

let next = 0;
/** A recording that wasn't open before. */
const fresh = () => `rec-${++next}`;

beforeEach(() => {
  mocks.getSession.mockImplementation((id: string) => Promise.resolve({ status: "ok", data: { summary: { id, durationS: 60 }, offsetS: 0 } }));
  mocks.getHighlights.mockResolvedValue({ status: "ok", data: { records: [] } });
  useHighlightCounts.setState({ counts: {} });
  useUi.getState().set({ rightOpen: true, topTab: "highlights", bottomTab: "export", exportFolded: false });
});

describe("the tab a recording opens on", () => {
  it.each([
    ["pending ones", { suggested: 2 }],
    ["kept ones", { kept: 1 }],
    ["only ignored ones", { ignored: 6 }],
  ])("is Highlights with %s", async (_, c) => {
    const id = fresh();
    useHighlightCounts.setState({ counts: { [id]: counts(c) } });
    useUi.getState().set({ topTab: "moments" });
    await open(id);
    expect(tab()).toBe("highlights");
  });

  it("is Moments without highlights", async () => {
    await open(fresh());
    expect(tab()).toBe("moments");
  });

  it("is Highlights if they could not be read, so that the message is seen", async () => {
    mocks.getHighlights.mockResolvedValue({ status: "error", error: { kind: "parse", message: "broken" } });
    useUi.getState().set({ topTab: "moments" });
    await open(fresh());
    expect(tab()).toBe("highlights");
  });

  it("is chosen again for the next recording, also for one that was open before", async () => {
    const [a, b] = [fresh(), fresh()];
    useHighlightCounts.setState({ counts: { [a]: counts({ kept: 1 }) } });
    await open(a);
    await open(b);
    expect(tab()).toBe("moments");
    await open(a);
    expect(tab()).toBe("highlights");
  });

  it("stays when highlights arrive later", async () => {
    const id = fresh();
    await open(id);
    useHighlightCounts.setState({ counts: { [id]: counts({ suggested: 5 }) } });
    expect(tab()).toBe("moments");
    // The Library was refreshed: the open recording is read again.
    await open(id);
    expect(tab()).toBe("moments");
  });

  it("stays as picked when the recording is read again, with its view", async () => {
    const id = fresh();
    useHighlightCounts.setState({ counts: { [id]: counts({ suggested: 1 }) } });
    await open(id);
    useUi.getState().set({ topTab: "moments" });
    useView.getState().setSelection(10, 20);
    await open(id);
    expect(tab()).toBe("moments");
    expect(useView.getState()).toMatchObject({ inS: 10, outS: 20 });
  });

  it("opens no closed column and leaves Export and Info alone", async () => {
    useUi.getState().set({ rightOpen: false, bottomTab: "info", exportFolded: true });
    await open(fresh());
    expect(shownPanels(useUi.getState(), true)).toEqual([]);
    expect(useUi.getState()).toMatchObject({ topTab: "moments", bottomTab: "info", exportFolded: true });
  });
});
