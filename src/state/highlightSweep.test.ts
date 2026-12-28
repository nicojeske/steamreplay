import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Gag, HighlightRecord, Status } from "../bindings";

const mocks = vi.hoisted(() => ({
  getHighlights: vi.fn(),
  ignoreHighlight: vi.fn(),
  ignoreRestOfGag: vi.fn(),
  restoreHighlight: vi.fn(),
  publishHighlight: vi.fn(),
  undoHighlightApprove: vi.fn(),
  setFireshareLastPeople: vi.fn(),
}));
vi.mock("../bindings", () => ({ commands: mocks }));
vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {
    onmessage: (e: unknown) => void = () => {};
  },
}));

import {
  confirmApprove,
  ignoreRestOfGag,
  ignoreSelected,
  isChanged,
  keepTitle,
  keptTitle,
  restoreSegments,
  selectHighlight,
  stepHighlight,
  stepSegments,
  toggleGag,
  useHighlights,
} from "./highlights";
import { useToasts } from "./toasts";
import { useUi } from "./ui";
import { useView } from "./view";

const ok = <T>(data: T) => Promise.resolve({ status: "ok" as const, data });
const flush = () => new Promise((r) => setTimeout(r, 0));

const record = (id: string, startS: number, rank = 3, status: Status = "suggested"): HighlightRecord => ({
  id,
  recording: "rec",
  segments: [{ startS, endS: startS + 20 }],
  kind: "funny",
  title: id,
  reason: "why",
  rank,
  status,
  model: "m",
  createdAt: "2026-12-12T00:00:00Z",
});
const gag = (id: string, members: string[]): Gag => ({ id, title: id, reason: "r", members, model: "m", createdAt: "" });

// The gag starts at 100 s. In Time order the list reads a, c, x, y, z (by time it would be a x y c z);
// in Rank order y, z, a, c, x.
const RECORDS = [record("a", 100), record("x", 500), record("y", 1000, 5), record("c", 2000), record("z", 3000, 4)];
const GAGS = [gag("g", ["a", "c"])];

/** The highlights file: what the next read returns. */
let onDisk: { records: HighlightRecord[]; gags: Gag[] };

/** Starts over with `records` and `gags` on disk and read. */
function seed(records: HighlightRecord[] = RECORDS, gags: Gag[] = GAGS) {
  onDisk = { records, gags };
  useHighlights.setState({ state: { kind: "ready", listing: { ...onDisk } as never } });
}

const setStatus = (id: string, status: Status) => {
  onDisk = { ...onDisk, records: onDisk.records.map((r) => (r.id === id ? { ...r, status } : r)) };
  return onDisk.records.find((r) => r.id === id)!;
};

const selected = () => useHighlights.getState().selectedId;
const byId = (id: string) => onDisk.records.find((r) => r.id === id)!;
const select = (id: string) => selectHighlight(byId(id));
/** The selection after each of `n` steps. */
const steps = (dir: 1 | -1, n: number) =>
  Array.from({ length: n }, () => {
    stepHighlight(dir);
    return selected();
  });

beforeEach(() => {
  for (const m of Object.values(mocks)) m.mockReset();
  mocks.getHighlights.mockImplementation(() => ok({ ...onDisk }));
  mocks.ignoreHighlight.mockImplementation((_r: string, _at: number, id: string) => ok(setStatus(id, "ignored")));
  mocks.restoreHighlight.mockImplementation((_r: string, _at: number, id: string) => ok(setStatus(id, "suggested")));
  mocks.undoHighlightApprove.mockImplementation((_r: string, _at: number, id: string) => ok(setStatus(id, "suggested")));
  // The export never ends, so the approved record stays in flight.
  mocks.publishHighlight.mockImplementation(() => new Promise(() => {}));
  mocks.setFireshareLastPeople.mockReturnValue(ok(null));
  useUi.getState().set({ highlightsSort: "time", highlightsShowIgnored: false });
  useHighlights.setState({ id: "rec", selectedId: null, selectedGagId: null, approvingId: null, inFlight: [], draft: null, edits: {}, collapsedGags: new Set() });
  seed();
  useView.getState().reset(5000);
  useToasts.setState({ toasts: [] });
});

describe("N and P", () => {
  it("go through the pending rows as Time sort lists them, a gag's members together", () => {
    expect(steps(1, 5)).toEqual(["a", "c", "x", "y", "z"]);
    expect(steps(-1, 4)).toEqual(["y", "x", "c", "a"]);
  });

  it("go through them as Rank sort lists them", () => {
    useUi.getState().set({ highlightsSort: "rank" });
    expect(steps(1, 5)).toEqual(["y", "z", "a", "c", "x"]);
    expect(steps(-1, 4)).toEqual(["c", "a", "z", "y"]);
  });

  it("stop at both ends", () => {
    select("a");
    expect(steps(-1, 1)).toEqual(["a"]);
    select("z");
    expect(steps(1, 1)).toEqual(["z"]);
  });

  it("start at the first or the last with nothing selected", () => {
    expect(steps(-1, 1)).toEqual(["z"]);
  });

  it("open a collapsed gag when the selection enters it", () => {
    toggleGag("g");
    select("x");
    expect(useHighlights.getState().collapsedGags.has("g")).toBe(true);
    expect(steps(-1, 1)).toEqual(["c"]);
    expect(useHighlights.getState().collapsedGags.has("g")).toBe(false);
  });

  it("go on from a row that isn't pending to the pending row next to it in the list", () => {
    // a is kept, so the gag still is pending and a stays at the top of the list.
    seed([record("a", 100, 3, "kept"), ...RECORDS.slice(1)]);
    select("a");
    expect(steps(1, 1)).toEqual(["c"]);
    // k is kept and on its own: below every pending row.
    seed([...RECORDS, record("k", 50, 3, "kept")]);
    select("k");
    expect(steps(-1, 1)).toEqual(["z"]);
    select("k");
    expect(steps(1, 1)).toEqual(["a"]);
  });
});

/** Decides the selected record with the key `X`, or with `A` and the picker's Enter. */
const decisions: [string, () => Promise<void>][] = [
  [
    "ignore",
    async () => {
      ignoreSelected();
      await flush();
    },
  ],
  [
    "approve",
    async () => {
      const r = byId(selected()!);
      confirmApprove(r, r.title, null);
      await flush();
    },
  ],
];

describe.each(decisions)("the step after %s", (_, decide) => {
  it("goes from a plain row to the next row of the list", async () => {
    select("x");
    await decide();
    expect(selected()).toBe("y");
  });

  it("goes from a gag member to the next member, and from the last one out of the gag", async () => {
    select("a");
    await decide();
    expect(selected()).toBe("c");
    await decide();
    expect(selected()).toBe("x");
  });

  it("goes from the last pending row to the first", async () => {
    select("z");
    await decide();
    expect(selected()).toBe("a");
  });

  it("follows Rank sort", async () => {
    useUi.getState().set({ highlightsSort: "rank" });
    select("z");
    await decide();
    expect(selected()).toBe("a");
  });
});

describe("the step after a decision that moves rows", () => {
  it("starts from where the row was before it changed its group", async () => {
    useUi.getState().set({ highlightsShowIgnored: true });
    select("x");
    // x now sits in the ignored group, at the end of the list.
    ignoreSelected();
    await flush();
    expect(selected()).toBe("y");
  });

  it("starts from where the gag was before all of it moved", async () => {
    // Rank sort: y, z, then the gag, then x. Its only pending member ignored, the gag moves to the kept group.
    useUi.getState().set({ highlightsSort: "rank" });
    seed([record("a", 100, 3, "kept"), ...RECORDS.slice(1)]);
    select("c");
    ignoreSelected();
    await flush();
    expect(selected()).toBe("x");
  });

  it("passes over a suggestion whose approval is still under way", async () => {
    select("y");
    confirmApprove(byId("y"), "y", null);
    select("x");
    ignoreSelected();
    await flush();
    expect(selected()).toBe("z");
  });

  it("goes past the gag when its pending rest is ignored", async () => {
    mocks.ignoreRestOfGag.mockImplementation(() => ok([setStatus("a", "ignored"), setStatus("c", "ignored")]));
    select("c");
    await ignoreRestOfGag(GAGS[0]);
    expect(selected()).toBe("x");
  });
});

describe("Undo", () => {
  const undo = async () => {
    useToasts.getState().toasts[0].actions?.[0].run();
    await flush();
  };

  it("of an ignore selects the record again", async () => {
    select("x");
    ignoreSelected();
    await flush();
    await undo();
    expect(selected()).toBe("x");
  });

  it("of an approve selects the record again", async () => {
    select("x");
    confirmApprove(byId("x"), "x", null);
    await flush();
    await undo();
    expect(selected()).toBe("x");
  });
});

describe("a title typed in the approve picker", () => {
  const undo = async () => {
    useToasts.getState().toasts[0].actions?.[0].run();
    await flush();
  };
  const type = (id: string, title: string) => keepTitle(byId(id), title);
  const kept = (id: string) => keptTitle(byId(id));

  it("is kept while other suggestions are selected", () => {
    select("x");
    type("x", "Mine ");
    select("y");
    select("x");
    expect(kept("x")).toBe("Mine ");
    expect(kept("y")).toBeUndefined();
  });

  it("is dropped when emptied", () => {
    select("x");
    type("x", "Mine");
    type("x", "  ");
    expect(kept("x")).toBeUndefined();
  });

  it("doesn't mark the suggestion as changed", () => {
    select("x");
    type("x", "Mine");
    expect(isChanged(byId("x"))).toBe(false);
  });

  it("stays through a trim, Undo and Original range, which don't undo it", () => {
    select("x");
    type("x", "Mine");
    expect(stepSegments(byId("x"), -1)).toBe(false);
    useView.getState().setIn(505);
    expect(kept("x")).toBe("Mine");
    restoreSegments(byId("x"));
    expect(kept("x")).toBe("Mine");
    stepSegments(byId("x"), -1);
    stepSegments(byId("x"), -1);
    expect(kept("x")).toBe("Mine");
    expect(isChanged(byId("x"))).toBe(false);
  });

  it("is gone after an ignore, also undone", async () => {
    select("x");
    type("x", "Mine");
    ignoreSelected();
    await flush();
    expect(kept("x")).toBeUndefined();
    await undo();
    expect(kept("x")).toBeUndefined();
  });

  it("is gone after an approve is undone", async () => {
    select("x");
    type("x", "Mine");
    confirmApprove(byId("x"), "Mine", null);
    await flush();
    await undo();
    expect(kept("x")).toBeUndefined();
  });

  it("stays when the clip could not be saved", async () => {
    mocks.publishHighlight.mockResolvedValue({ status: "error", error: "disk full" });
    select("x");
    type("x", "Mine");
    confirmApprove(byId("x"), "Mine", null);
    await flush();
    expect(useHighlights.getState().inFlight).toEqual([]);
    expect(kept("x")).toBe("Mine");
  });

  it("is gone once the record is kept", async () => {
    select("x");
    type("x", "Mine");
    setStatus("x", "kept");
    await useHighlights.getState().load("rec");
    setStatus("x", "suggested");
    expect(kept("x")).toBeUndefined();
  });
});

describe("a decision that is refused", () => {
  const refused = () => Promise.resolve({ status: "error", error: { kind: "conflict", message: "It is kept now" } });
  const errors = () => useToasts.getState().toasts.filter((t) => t.kind === "error").map((t) => t.text);
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it("says what could not be done with which suggestion, also for its Undo", async () => {
    mocks.ignoreHighlight.mockImplementationOnce(refused);
    mocks.restoreHighlight.mockImplementation(refused);
    select("a");
    ignoreSelected();
    await flush();
    ignoreSelected();
    await flush();
    useToasts.getState().toasts[1].actions![0].run();
    await flush();
    const { title } = byId("a");
    expect(errors()).toEqual([`Could not ignore “${title}”: It is kept now.`, `Could not bring “${title}” back: It is kept now.`]);
  });
});
