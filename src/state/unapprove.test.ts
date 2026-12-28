import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HighlightRecord, Unapproved } from "../bindings";

const mocks = vi.hoisted(() => ({
  getHighlights: vi.fn(),
  unapproveHighlight: vi.fn(),
  undoUnapproveHighlight: vi.fn(),
  discardSetAsideClip: vi.fn(),
}));
vi.mock("../bindings", () => ({ commands: mocks }));
vi.mock("@tauri-apps/api/core", () => ({ Channel: class {} }));

import { isChanged, selectHighlight, unapprove, useHighlights } from "./highlights";
import { toast, useToasts } from "./toasts";
import { useView } from "./view";

const ok = <T>(data: T) => Promise.resolve({ status: "ok" as const, data });
const failing = (kind: string, message: string) => Promise.resolve({ status: "error" as const, error: { kind, message } });
const flush = () => new Promise((r) => setTimeout(r, 0));

const kept: HighlightRecord = {
  id: "h1",
  recording: "rec",
  segments: [{ startS: 10, endS: 20 }],
  kind: "funny",
  title: "Ace",
  reason: "why",
  rank: 3,
  status: "kept",
  model: "m",
  createdAt: "2026-12-12T00:00:00Z",
  clip: "/data/h1.mp4",
  people: ["anna"],
};
const URL = "https://clips.example.com/w/abc";
const FILE = "rec.h1.123.mp4";

/** The highlights file's record: what the next read returns. */
let onDisk: HighlightRecord;

/** What un-approving `r` answers. */
const unapprovedOf = ({ clip, ...r }: HighlightRecord): Unapproved => ({ record: { ...r, status: "ignored" }, setAside: { clip: clip!, file: FILE } });

const toasts = () => useToasts.getState().toasts;
const texts = () => toasts().map((t) => t.text);
/** Presses `label` on the newest toast, which goes with it as in the app. */
const press = (label: string) => {
  const t = toasts()[toasts().length - 1];
  const a = t.actions?.find((x) => x.label === label);
  if (!a) throw new Error(`no ${label} on “${t.text}”`);
  a.run();
  toast.dismiss(t.id);
};

beforeEach(() => {
  // First: a toast left by the test before deletes its clip when it goes.
  useToasts.setState({ toasts: [] });
  for (const m of Object.values(mocks)) m.mockReset();
  onDisk = kept;
  mocks.getHighlights.mockImplementation(() => ok({ records: [onDisk], gags: [] }));
  mocks.unapproveHighlight.mockImplementation(() => {
    const unapproved = unapprovedOf(onDisk);
    onDisk = unapproved.record;
    return ok(unapproved);
  });
  mocks.undoUnapproveHighlight.mockImplementation(() => ok((onDisk = kept)));
  mocks.discardSetAsideClip.mockImplementation(() => ok(null));
  useHighlights.setState({ id: "rec", state: { kind: "ready", listing: { records: [kept], gags: [] } as never }, selectedId: null, draft: null, edits: {}, inFlight: [] });
  useView.getState().reset(100);
});

const statusShown = () => {
  const { state } = useHighlights.getState();
  return state.kind === "ready" ? state.listing.records[0].status : state.kind;
};

describe("un-approving a kept highlight", () => {
  it("says so, and that a video on Fireshare stays there", async () => {
    await unapprove(kept);
    expect(statusShown()).toBe("ignored");
    onDisk = { ...kept, fireshareUrl: URL };
    await unapprove(onDisk);
    expect(texts()).toEqual(["Un-approved “Ace”; its clip is deleted", "Un-approved “Ace”; its clip is deleted, but the video is still on Fireshare"]);
  });

  it("deletes the clip once the toast is gone, and not before", async () => {
    await unapprove(kept);
    toast.info("Something else");
    toast.dismiss(toasts()[1].id);
    expect(mocks.discardSetAsideClip).not.toHaveBeenCalled();
    toast.dismiss(toasts()[0].id);
    expect(mocks.discardSetAsideClip.mock.calls).toEqual([[FILE]]);
    toast.info("Something else");
    expect(mocks.discardSetAsideClip).toHaveBeenCalledTimes(1);
  });

  it("puts it back with Undo, and the clip isn't deleted", async () => {
    await unapprove(kept);
    press("Undo");
    await flush();
    expect(mocks.undoUnapproveHighlight.mock.calls).toEqual([["rec", 0, unapprovedOf(kept)]]);
    expect(statusShown()).toBe("kept");
    expect(texts()).toEqual([]);
    expect(mocks.discardSetAsideClip).not.toHaveBeenCalled();
  });

  it("puts it back in its recording after another one was opened", async () => {
    await unapprove(kept);
    useHighlights.setState({ id: "other" });
    press("Undo");
    await flush();
    expect(mocks.undoUnapproveHighlight).toHaveBeenCalledWith("rec", 0, unapprovedOf(kept));
    expect(useHighlights.getState().id).toBe("other");
  });

  it("shows the stored range again after Undo when it was trimmed meanwhile", async () => {
    selectHighlight(kept);
    await unapprove(kept);
    useView.getState().setIn(14);
    expect(isChanged(onDisk)).toBe(true);
    press("Undo");
    await flush();
    expect(useView.getState()).toMatchObject({ inS: 10, outS: 20 });
    expect(isChanged(kept)).toBe(false);
  });

  it("offers no Undo when the clip was gone already", async () => {
    mocks.unapproveHighlight.mockReturnValue(ok({ record: unapprovedOf(kept).record }));
    await unapprove(kept);
    expect(texts()).toEqual(["Un-approved “Ace”; its clip was gone already"]);
    expect(toasts()[0].actions).toBeUndefined();
    toast.dismiss(toasts()[0].id);
    expect(mocks.discardSetAsideClip).not.toHaveBeenCalled();
  });

  it("shows why it could not be un-approved, without Undo", async () => {
    mocks.unapproveHighlight.mockReturnValue(failing("io", "Its clip could not be moved"));
    await unapprove(kept);
    expect(texts()).toEqual(["Could not un-approve “Ace”: Its clip could not be moved."]);
    expect(toasts()[0].actions).toBeUndefined();
  });
});

describe("an Undo that fails", () => {
  it("says so and deletes the clip when the record has changed", async () => {
    await unapprove(kept);
    mocks.undoUnapproveHighlight.mockReturnValue(failing("conflict", "It has changed since"));
    press("Undo");
    await flush();
    expect(texts()).toEqual(["Could not undo un-approving “Ace”: It has changed since."]);
    expect(toasts()[0].actions).toBeUndefined();
    expect(mocks.discardSetAsideClip.mock.calls).toEqual([[FILE]]);
  });

  it("offers Undo again when something went wrong on the way, and keeps the clip that long", async () => {
    await unapprove(kept);
    mocks.undoUnapproveHighlight.mockReturnValueOnce(failing("io", "The drive is full"));
    press("Undo");
    await flush();
    expect(texts()).toEqual(["Could not undo un-approving “Ace”: The drive is full."]);
    expect(mocks.discardSetAsideClip).not.toHaveBeenCalled();

    press("Undo");
    await flush();
    expect(statusShown()).toBe("kept");
    expect(mocks.discardSetAsideClip).not.toHaveBeenCalled();
  });
});
