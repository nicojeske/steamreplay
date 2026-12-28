import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Gag, HighlightRecord } from "../bindings";

const mocks = vi.hoisted(() => ({
  getHighlights: vi.fn(),
  startGag: vi.fn(),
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
  endGagNaming,
  ignoreRestOfGag,
  nameGag,
  selectGag,
  selectHighlight,
  startGag,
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
    namingGagId: null,
    approvingId: null,
    inFlight: [],
  });
  useView.setState({ durationS: 5000 });
  useToasts.setState({ toasts: [] });
});

describe("selecting", () => {
  it("selects a running gag from its header, and a plain record takes the selection off it", () => {
    selectGag(g1);
    expect(useHighlights.getState().selectedGagId).toBe("g1");
    selectHighlight(records[3]);
    expect(useHighlights.getState().selectedGagId).toBeNull();
  });
});

describe("naming a running gag", () => {
  beforeEach(() => {
    mocks.renameGag.mockImplementation((_r: string, _g: string, title: string) => ok({ ...g1, title }));
    nameGag(g1);
  });

  it("saves the trimmed name and shows the new list", async () => {
    expect(useHighlights.getState().namingGagId).toBe("g1");
    await endGagNaming(g1, "  Nico vs. Claw ");
    expect(mocks.renameGag).toHaveBeenCalledWith("rec", "g1", "Nico vs. Claw");
    expect(mocks.getHighlights).toHaveBeenCalledWith("rec", 0);
    expect(useHighlights.getState().namingGagId).toBeNull();
  });

  it("writes once when the field closes after Enter, and nothing after Esc", async () => {
    await Promise.all([endGagNaming(g1, "Hat"), endGagNaming(g1, "Hat")]);
    expect(mocks.renameGag).toHaveBeenCalledTimes(1);

    nameGag(g1);
    await Promise.all([endGagNaming(g1, null), endGagNaming(g1, "Dropped")]);
    expect(mocks.renameGag).toHaveBeenCalledTimes(1);
  });

  it("changes nothing with a blank name or the same one", async () => {
    await endGagNaming(g1, "   ");
    nameGag(g1);
    await endGagNaming(g1, "Claw");
    expect(mocks.renameGag).not.toHaveBeenCalled();
    expect(useHighlights.getState().namingGagId).toBeNull();
  });

  it("opens the field again only once the name typed before is saved", async () => {
    const saved = endGagNaming(g1, "Hat");
    nameGag(g1);
    expect(useHighlights.getState().namingGagId).toBeNull();
    await saved;
    await flush();
    expect(useHighlights.getState().namingGagId).toBe("g1");
  });

  it("deletes only once the name is written, and Undo brings the new name back", async () => {
    let written = () => {};
    const renamed = { ...g1, title: "Hat" };
    mocks.renameGag.mockReturnValue(new Promise((done) => (written = () => done({ status: "ok", data: renamed }))));
    mocks.deleteGag.mockReturnValue(ok(null));
    mocks.restoreGag.mockReturnValue(ok(renamed));
    // One click on Delete leaves the field first.
    void endGagNaming(g1, "Hat");
    const deleted = deleteGag(g1);
    await flush();
    expect(mocks.deleteGag).not.toHaveBeenCalled();

    mocks.getHighlights.mockImplementation(() => ok(listing({ gags: [renamed] })));
    written();
    await deleted;
    press("Deleted running gag “Hat”", "Undo");
    await flush();
    expect(mocks.restoreGag).toHaveBeenCalledWith("rec", renamed);
  });
});

describe("a name typed and left by clicking a button of the gag", () => {
  const renamed = { ...g1, title: "Hat" };
  /** Renames the gag, clicks `act` while the name is being written, and then writes it. */
  const whileNaming = async (act: (gag: Gag) => Promise<void>) => {
    let written = () => {};
    mocks.renameGag.mockReturnValue(new Promise((done) => (written = () => done({ status: "ok", data: renamed }))));
    void endGagNaming(g1, "Hat");
    const acted = act(g1);
    mocks.getHighlights.mockImplementation(() => ok(listing({ gags: [renamed] })));
    written();
    await acted;
  };
  const refused = () => Promise.resolve({ status: "error" as const, error: { kind: "conflict" as const, message: "No" } });

  beforeEach(() => useHighlights.setState({ namingGagId: "g1" }));

  it("is what a failure to take a member out or to add one calls it", async () => {
    mocks.removeGagMember.mockReturnValue(refused());
    mocks.addGagMember.mockReturnValue(refused());
    await whileNaming((gag) => takeOutOfGag(gag, records[0]));
    useHighlights.setState({ namingGagId: "g1", state: { kind: "ready", listing: listing() } });
    await whileNaming((gag) => addToGag(gag, records[3]));
    expect(toastTexts()).toEqual(["Could not take “h1” out of “Hat”: No.", "Could not add “h4” to “Hat”: No."]);
  });

  it("is what ignoring the rest calls it", async () => {
    mocks.ignoreRestOfGag.mockReturnValueOnce(refused()).mockReturnValueOnce(ok([])).mockReturnValueOnce(ok([records[0]]));
    for (let i = 0; i < 3; i++) {
      useHighlights.setState({ namingGagId: "g1", state: { kind: "ready", listing: listing() } });
      await whileNaming(ignoreRestOfGag);
    }
    expect(toastTexts()).toEqual(["Could not ignore the rest of “Hat”: No.", "Nothing pending left in “Hat”", "Ignored 1 of “Hat”"]);
  });
});

describe("starting a running gag", () => {
  const g2 = { ...gag("g2", ["h4"]), title: "h4", reason: "", model: "person" };

  it("selects the new gag and opens its name field", async () => {
    mocks.startGag.mockImplementation(() => {
      mocks.getHighlights.mockImplementation(() => ok(listing({ gags: [g1, g2] })));
      return ok(g2);
    });
    await startGag(records[3]);
    expect(mocks.startGag).toHaveBeenCalledWith("rec", "h4");
    expect(useHighlights.getState()).toMatchObject({ selectedGagId: "g2", namingGagId: "g2" });
  });

  it("only says so when the record can't start one", async () => {
    mocks.startGag.mockReturnValue(Promise.resolve({ status: "error", error: { kind: "conflict", message: "It is already in “The hat”" } }));
    await startGag(records[0]);
    expect(useToasts.getState().toasts).toMatchObject([{ kind: "error", text: "Could not start a running gag with “h1”: It is already in “The hat”." }]);
    expect(useHighlights.getState()).toMatchObject({ selectedGagId: null, namingGagId: null });
  });

  it("selects nothing in another recording opened meanwhile", async () => {
    mocks.startGag.mockImplementation(() => {
      useHighlights.setState({ id: "other" });
      return ok(g2);
    });
    await startGag(records[3]);
    expect(useHighlights.getState()).toMatchObject({ selectedGagId: null, namingGagId: null });
  });
});

describe("editing a running gag", () => {
  it("takes a member out and adds a record to a gag", async () => {
    mocks.removeGagMember.mockReturnValue(ok(g1));
    mocks.addGagMember.mockReturnValue(ok(g1));
    await takeOutOfGag(g1, records[0]);
    expect(mocks.removeGagMember).toHaveBeenCalledWith("rec", "g1", "h1");
    await addToGag(g1, records[3]);
    expect(mocks.addGagMember).toHaveBeenCalledWith("rec", "g1", "h4");
  });

  it("shows an error and still reads the list again when a change fails", async () => {
    mocks.addGagMember.mockReturnValue(Promise.resolve({ status: "error", error: { kind: "conflict", message: "It is already in “The hat”" } }));
    await addToGag(g1, records[3]);
    expect(useToasts.getState().toasts).toMatchObject([{ kind: "error", text: "Could not add “h4” to “Claw”: It is already in “The hat”." }]);
    expect(mocks.getHighlights).toHaveBeenCalled();
  });

  it("ignores the pending rest with an Undo that makes them pending again", async () => {
    mocks.ignoreRestOfGag.mockReturnValue(ok([{ ...records[0], status: "ignored" }, { ...records[2], status: "ignored" }]));
    mocks.restoreHighlight.mockImplementation((_r: string, _at: number, id: string) => ok(record(id, 0)));
    await ignoreRestOfGag(g1);
    expect(mocks.ignoreRestOfGag).toHaveBeenCalledWith("rec", 0, "g1");
    expect(toastTexts()).toEqual(["Ignored 2 of “Claw”"]);

    press("Ignored 2", "Undo");
    await flush();
    expect(mocks.restoreHighlight.mock.calls.map((c) => c.slice(0, 4))).toEqual([
      ["rec", 0, "h1", null],
      ["rec", 0, "h3", null],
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

  it("says what could not be done with which gag, also for the Undos", async () => {
    const refused = (message: string) => Promise.resolve({ status: "error", error: { kind: "conflict", message } });
    mocks.deleteGag.mockReturnValueOnce(refused("The running gag is not on record any more")).mockReturnValue(ok(null));
    mocks.ignoreRestOfGag.mockReturnValueOnce(refused("The running gag is not on record any more")).mockReturnValue(ok([records[0]]));
    mocks.restoreGag.mockReturnValue(refused("“h1” is in “Neu” now"));
    mocks.restoreHighlight.mockReturnValue(refused("It is kept now"));
    await deleteGag(g1);
    await ignoreRestOfGag(g1);
    await deleteGag(g1);
    press("Deleted running gag", "Undo");
    await flush();
    await ignoreRestOfGag(g1);
    press("Ignored 1", "Undo");
    await flush();
    expect(useToasts.getState().toasts.filter((t) => t.kind === "error").map((t) => t.text)).toEqual([
      "Could not delete the running gag “Claw”: The running gag is not on record any more.",
      "Could not ignore the rest of “Claw”: The running gag is not on record any more.",
      "Could not bring the running gag “Claw” back: “h1” is in “Neu” now.",
      "Could not bring “h1” back: It is kept now.",
    ]);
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
