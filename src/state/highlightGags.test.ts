import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Gag, HighlightRecord } from "../bindings";

const mocks = vi.hoisted(() => ({
  getHighlights: vi.fn(),
  renameGag: vi.fn(),
  addGagMember: vi.fn(),
  removeGagMember: vi.fn(),
  deleteGag: vi.fn(),
  restoreGag: vi.fn(),
  ignoreRestOfGag: vi.fn(),
  restoreHighlight: vi.fn(),
}));
vi.mock("../bindings", () => ({ commands: mocks }));
vi.mock("@tauri-apps/api/core", () => ({ Channel: class {} }));

import {
  addToGag,
  deleteGag,
  ignoreRestOfGag,
  renameGag,
  selectGag,
  selectHighlight,
  stepHighlight,
  takeOutOfGag,
  useHighlights,
} from "./highlights";
import { useToasts } from "./toasts";
import { useView } from "./view";

const ok = <T>(data: T) => Promise.resolve({ status: "ok" as const, data });
const flush = () => new Promise((r) => setTimeout(r, 0));

const record = (id: string, startS: number, over: Partial<HighlightRecord> = {}): HighlightRecord => ({
  id,
  recording: "rec",
  segments: [{ startS, endS: startS + 20 }],
  kind: "funny",
  title: id,
  reason: "why",
  rank: 3,
  status: "suggested",
  model: "m",
  createdAt: "2026-12-12T00:00:00Z",
  ...over,
});
const gag = (id: string, members: string[]): Gag => ({
  id,
  title: "Claw",
  reason: "Kehrt wieder",
  members,
  model: "m",
  createdAt: "2026-12-12T00:00:00Z",
});

const records = [record("h1", 100), record("h2", 1000), record("h3", 2000), record("h4", 3000), record("h5", 500)];
const g1 = gag("g1", ["h1", "h3"]);
const listing = (over: { records?: HighlightRecord[]; gags?: Gag[] } = {}) =>
  ({ records, gags: [g1], counts: {}, gathered: true, ...over }) as never;

const toastTexts = () => useToasts.getState().toasts.map((t) => t.text);
const press = (text: string, label: string) => {
  const t = useToasts.getState().toasts.find((x) => x.text.startsWith(text));
  const a = t?.actions?.find((x) => x.label === label);
  if (!a) throw new Error(`no ${label} on “${text}” in ${JSON.stringify(toastTexts())}`);
  a.run();
};

beforeEach(() => {
  for (const m of Object.values(mocks)) m.mockReset();
  mocks.getHighlights.mockImplementation(() => ok(listing()));
  useHighlights.setState({
    id: "rec",
    state: { kind: "ready", listing: listing() },
    selectedId: null,
    selectedGagId: null,
    approvingId: null,
    inFlight: [],
  });
  useView.setState({ durationS: 5000 });
  useToasts.setState({ toasts: [] });
});

describe("stepping through suggestions", () => {
  it("goes through pending suggestions in time order, running gag members included", () => {
    const seen: (string | null)[] = [];
    for (let i = 0; i < 5; i++) {
      stepHighlight(1);
      seen.push(useHighlights.getState().selectedId);
    }
    expect(seen).toEqual(["h1", "h5", "h2", "h3", "h4"]);
    stepHighlight(-1);
    expect(useHighlights.getState().selectedId).toBe("h3");
  });
});

describe("selecting", () => {
  it("selects a running gag from its header, and a plain record takes the selection off it", () => {
    selectGag(g1);
    expect(useHighlights.getState().selectedGagId).toBe("g1");
    selectHighlight(records[3]);
    expect(useHighlights.getState().selectedGagId).toBeNull();
  });
});

describe("editing a running gag", () => {
  it("renames it with the trimmed title and shows the new list", async () => {
    mocks.renameGag.mockReturnValue(ok({ ...g1, title: "Nico vs. Claw" }));
    await renameGag(g1, "  Nico vs. Claw ");
    expect(mocks.renameGag).toHaveBeenCalledWith("rec", "g1", "Nico vs. Claw");
    expect(mocks.getHighlights).toHaveBeenCalledWith("rec");
  });

  it("does not rename it to a blank title", async () => {
    await renameGag(g1, "   ");
    expect(mocks.renameGag).not.toHaveBeenCalled();
  });

  it("takes a member out and adds a record to a gag", async () => {
    mocks.removeGagMember.mockReturnValue(ok(g1));
    mocks.addGagMember.mockReturnValue(ok(g1));
    await takeOutOfGag(g1, records[0]);
    expect(mocks.removeGagMember).toHaveBeenCalledWith("rec", "g1", "h1");
    await addToGag(g1, records[3]);
    expect(mocks.addGagMember).toHaveBeenCalledWith("rec", "g1", "h4");
  });

  it("shows an error and still reads the list again when a change fails", async () => {
    mocks.addGagMember.mockReturnValue(Promise.resolve({ status: "error", error: { kind: "conflict", message: "already in a gag" } }));
    await addToGag(g1, records[3]);
    expect(useToasts.getState().toasts[0].kind).toBe("error");
    expect(mocks.getHighlights).toHaveBeenCalled();
  });

  it("ignores the pending rest with an Undo that makes them pending again", async () => {
    mocks.ignoreRestOfGag.mockReturnValue(ok([{ ...records[0], status: "ignored" }, { ...records[2], status: "ignored" }]));
    mocks.restoreHighlight.mockImplementation((_r: string, id: string) => ok(record(id, 0)));
    await ignoreRestOfGag(g1);
    expect(mocks.ignoreRestOfGag).toHaveBeenCalledWith("rec", "g1");
    expect(toastTexts()).toEqual(["Ignored 2 of “Claw”"]);

    press("Ignored 2", "Undo");
    await flush();
    expect(mocks.restoreHighlight.mock.calls.map((c) => c.slice(0, 3))).toEqual([
      ["rec", "h1", null],
      ["rec", "h3", null],
    ]);
  });

  it("says so when no member was pending, and offers no Undo", async () => {
    mocks.ignoreRestOfGag.mockReturnValue(ok([]));
    await ignoreRestOfGag(g1);
    expect(useToasts.getState().toasts[0].actions).toBeUndefined();
  });

  it("deletes a gag, with an Undo that puts it back as it was", async () => {
    useHighlights.setState({ selectedGagId: "g1" });
    mocks.deleteGag.mockReturnValue(ok(null));
    mocks.restoreGag.mockReturnValue(ok(g1));
    await deleteGag(g1);
    expect(mocks.deleteGag).toHaveBeenCalledWith("rec", "g1");
    expect(useHighlights.getState().selectedGagId).toBeNull();
    expect(toastTexts()).toEqual(["Deleted running gag “Claw”"]);

    press("Deleted running gag", "Undo");
    await flush();
    expect(mocks.restoreGag).toHaveBeenCalledWith("rec", g1);
  });

  it("acts on the recording it was started on when another one opened meanwhile", async () => {
    mocks.deleteGag.mockReturnValue(ok(null));
    mocks.restoreGag.mockReturnValue(ok(g1));
    await deleteGag(g1);
    const reads = mocks.getHighlights.mock.calls.length;
    useHighlights.setState({ id: "other" });
    press("Deleted running gag", "Undo");
    await flush();
    expect(mocks.restoreGag).toHaveBeenCalledWith("rec", g1);
    // It is not the open recording any more, so its list is not read into the view.
    expect(mocks.getHighlights.mock.calls.length).toBe(reads);
  });
});
