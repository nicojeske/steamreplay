import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DiscoveryInfo, SessionSummary } from "../bindings";

const mocks = vi.hoisted(() => ({
  listSessions: vi.fn(),
  getDiscoveryInfo: vi.fn(),
  getSession: vi.fn(),
  getHighlights: vi.fn(),
  getHighlightCounts: vi.fn(),
}));
vi.mock("../bindings", () => ({ commands: mocks }));

// The name of a recording writes the time as the locale does.
vi.spyOn(Date.prototype, "toLocaleTimeString").mockReturnValue("20:15");
const { loadRecordings, openRecording, useRecordings } = await import("./recordings");
const { useToasts } = await import("./toasts");
const { useUi } = await import("./ui");
const { useView } = await import("./view");

const ok = (data: unknown) => ({ status: "ok", data });
const failed = (message: string) => ({ status: "error", error: { kind: "io", message } });
const startedAt = `${new Date().toLocaleDateString("sv")}T20:15:00`;
const summary = (id: string) => ({ id, gameName: "Goblin Tunnels", durationS: 60, offsetS: 0, startedAt }) as SessionSummary;
const folders = { checkedRoots: [{ path: "/steam", exists: true }], recordingsRootOverride: null } as unknown as DiscoveryInfo;
const state = () => useRecordings.getState();
const toasts = () => useToasts.getState().toasts.map((t) => t.text);
/** An answer to give later. */
function later() {
  let answer!: (value: unknown) => void;
  return { promise: new Promise((resolve) => (answer = resolve)), answer };
}

beforeEach(() => {
  mocks.listSessions.mockResolvedValue(ok([summary("a"), summary("b")]));
  mocks.getDiscoveryInfo.mockResolvedValue(ok(folders));
  mocks.getSession.mockImplementation((id: string) => Promise.resolve(ok({ summary: summary(id), offsetS: 0 })));
  mocks.getHighlights.mockResolvedValue(ok({ records: [] }));
  mocks.getHighlightCounts.mockResolvedValue(ok({}));
  useRecordings.setState(useRecordings.getInitialState(), true);
  useToasts.setState({ toasts: [] });
  useUi.getState().set({ lastSessionId: null });
});

describe("the list of recordings", () => {
  it("still shows the checked folders when it can't be read, and says why without a toast", async () => {
    mocks.listSessions.mockResolvedValue(failed("permission denied"));
    await loadRecordings();
    expect(state()).toMatchObject({ sessions: null, listError: "permission denied", info: folders });
    expect(toasts()).toEqual([]);
  });

  it("shows when the checked folders can't be read", async () => {
    mocks.getDiscoveryInfo.mockResolvedValue(failed("no home folder"));
    await loadRecordings();
    expect(state()).toMatchObject({ listError: null, info: null, infoError: "no home folder" });
    expect(state().sessions).toHaveLength(2);
    expect(toasts()).toEqual([]);
  });

  it("is loading again on Retry, then there", async () => {
    mocks.listSessions.mockResolvedValueOnce(failed("permission denied"));
    await loadRecordings();
    const retry = loadRecordings();
    expect(state()).toMatchObject({ sessions: null, listError: null, reading: true });
    await retry;
    expect(state()).toMatchObject({ listError: null, reading: false });
    expect(state().sessions).toHaveLength(2);
  });

  it("stays when a refresh fails, which toasts", async () => {
    await loadRecordings();
    mocks.listSessions.mockResolvedValue(failed("drive is gone"));
    await loadRecordings();
    expect(state().sessions).toHaveLength(2);
    expect(state()).toMatchObject({ listError: null, reading: false });
    expect(toasts()).toEqual(["drive is gone"]);
  });

  it("is the one asked for last when two reads overlap", async () => {
    const slow = later();
    mocks.listSessions.mockReturnValueOnce(slow.promise);
    const first = loadRecordings();
    await loadRecordings();
    slow.answer(ok([]));
    await first;
    expect(state().sessions).toHaveLength(2);
  });
});

describe("opening a recording", () => {
  it("reopens the last one, which shows as opening together with the list", async () => {
    useUi.getState().set({ lastSessionId: "b" });
    const seen: string[] = [];
    const stop = useRecordings.subscribe((s) => s.sessions && seen.push(`${s.selectedId} ${s.recording?.kind}`));
    await loadRecordings();
    await vi.waitFor(() => expect(state().recording?.kind).toBe("ready"));
    stop();
    expect(seen[0]).toBe("b opening");
  });

  it("opens none if the last one is gone", async () => {
    useUi.getState().set({ lastSessionId: "deleted" });
    await loadRecordings();
    expect(state()).toMatchObject({ selectedId: null, recording: null });
  });

  it("selects it at once and remembers it", async () => {
    await loadRecordings();
    const opening = openRecording("a");
    expect(state()).toMatchObject({ selectedId: "a", recording: { kind: "opening" } });
    await opening;
    expect(state().recording).toMatchObject({ kind: "ready", detail: { summary: { id: "a" } } });
    expect(useUi.getState().lastSessionId).toBe("a");
  });

  it("says why it failed, without a toast, and opens on Retry", async () => {
    await loadRecordings();
    mocks.getSession.mockResolvedValueOnce(failed("chunk folder is gone"));
    await openRecording("a");
    expect(state()).toMatchObject({ selectedId: "a", recording: { kind: "failed", message: "Could not open Goblin Tunnels, Today 20:15: chunk folder is gone." } });
    expect(toasts()).toEqual([]);
    await openRecording("a");
    expect(state().recording?.kind).toBe("ready");
  });

  it("shows the one picked last, whichever is read first", async () => {
    await loadRecordings();
    const slow = later();
    mocks.getSession.mockReturnValueOnce(slow.promise);
    const first = openRecording("a");
    await openRecording("b");
    slow.answer(failed("too late"));
    await first;
    expect(state().recording).toMatchObject({ kind: "ready", detail: { summary: { id: "b" } } });
  });

  const gone = { status: "error", error: { kind: "notFound", message: "session 111/bg/bg_900001_20261222_201530 not found" } };

  it("says in a sentence that a recording to open is gone, with what was not found as details", async () => {
    await loadRecordings();
    mocks.getSession.mockResolvedValueOnce(gone);
    await openRecording("a");
    expect(state().recording).toEqual({
      kind: "failed",
      message: "Could not open Goblin Tunnels, Today 20:15: it is gone, or its drive is not connected.",
      details: "session 111/bg/bg_900001_20261222_201530 not found",
    });
  });

  it("says the same as a toast when a refresh finds the open one gone", async () => {
    await loadRecordings();
    await openRecording("a");
    mocks.listSessions.mockResolvedValue(ok([summary("b")]));
    mocks.getSession.mockResolvedValue(gone);
    await loadRecordings();
    await vi.waitFor(() => expect(useToasts.getState().toasts).toHaveLength(1));
    expect(useToasts.getState().toasts[0]).toMatchObject({
      kind: "error",
      text: "Could not refresh Goblin Tunnels, Today 20:15: it is gone, or its drive is not connected.",
      details: "session 111/bg/bg_900001_20261222_201530 not found",
    });
    expect(state().recording?.kind).toBe("ready");
  });

  it("keeps the open one when a refresh can't read it again, and toasts", async () => {
    await loadRecordings();
    await openRecording("a");
    mocks.getSession.mockResolvedValue(failed("chunk folder is gone"));
    await loadRecordings();
    await vi.waitFor(() => expect(toasts()).toEqual(["Could not refresh Goblin Tunnels, Today 20:15: chunk folder is gone."]));
    expect(state().recording?.kind).toBe("ready");
  });

  it("closes the open one when no recordings are left", async () => {
    await loadRecordings();
    await openRecording("a");
    mocks.listSessions.mockResolvedValue(ok([]));
    await loadRecordings();
    expect(state()).toMatchObject({ sessions: [], selectedId: null, recording: null });
  });

  it("moves the selection when the recording shown before a failed open is read again, trimmed meanwhile", async () => {
    await loadRecordings();
    await openRecording("a");
    useView.getState().setSelection(30, 40);
    mocks.getSession.mockResolvedValue(failed("chunk folder is gone"));
    await openRecording("b");
    // The oldest 9 s of "a" are deleted, and the Library is read again with "b" still picked.
    mocks.listSessions.mockResolvedValue(ok([{ ...summary("a"), offsetS: 9, durationS: 51 }, summary("b")]));
    await loadRecordings();
    await vi.waitFor(() => expect(state().reading).toBe(false));
    mocks.getSession.mockResolvedValue(ok({ summary: { ...summary("a"), durationS: 51 }, offsetS: 9 }));
    await openRecording("a");
    expect(useView.getState()).toMatchObject({ inS: 21, outS: 31 });
  });
});
