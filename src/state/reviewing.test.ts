import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QueuedClip } from "../bindings";

const mocks = vi.hoisted(() => ({
  listUploadedClips: vi.fn(),
  fireshareReviewStates: vi.fn(),
  fireshareReviewQueue: vi.fn(),
  fireshareReportReviewing: vi.fn(),
  fireshareLeaveReviewing: vi.fn(),
}));
vi.mock("../bindings", () => ({ commands: mocks }));

import { answerLeave, answerTaken, closeClipEditor, leaveClip, leaveToQuit, openClipEditor, openNextClip, setClipEdits, useClipEditor } from "./clipEditor";
import { useFireshare } from "./fireshare";
import { RENEW_MS, useReviewing } from "./reviewing";
import { refreshReviewStates, reviewQueueNow, stopReviewPolling, useReviewStates } from "./reviewStates";

const SERVER = "https://clips.example.com";
const ok = <T>(data: T) => ({ status: "ok" as const, data });
const down = { status: "error" as const, error: { kind: "serverError", message: "Bad Gateway" } };

/** What Fireshare holds: who else has a clip open, by video id, and which this account has. */
const others = new Map<string, string[]>();
const mine = new Set<string>();
/** Every report and leave in the order Fireshare got them: "aa?" only if free, "aa" in any case, "-aa" left. */
let calls: string[] = [];
let tokenQueue = true;

const queued = (videoId: string): QueuedClip => ({
  videoId,
  url: `${SERVER}/w/${videoId}`,
  title: videoId,
  uploader: "Tim",
  own: false,
  game: null,
  duration: null,
  heldAt: null,
  hasCorrection: false,
  reviewing: others.get(videoId) ?? [],
});

const listed = (videoId: string) => {
  const found = reviewQueueNow().groups.flatMap((g) => g.entries).find((e) => e.videoId === videoId);
  if (!found) throw new Error(`${videoId} is not listed`);
  return found;
};
const open = (videoId: string) => openClipEditor(listed(videoId));
const shown = () => useClipEditor.getState().entry?.videoId;
const question = () => useClipEditor.getState().taken?.names;
const leaveAsked = () => useClipEditor.getState().asking;
const settle = () => vi.advanceTimersByTimeAsync(0);
const unsaved = () => setClipEdits({ stored: false, error: "Offline.", lost: false, finishTyping: () => {}, flush: () => {}, discard: () => {} });
/** Until the returned function is called, the answer to the next report is on its way. */
function slowReport() {
  let release = () => {};
  const waited = new Promise<void>((r) => (release = r));
  const normal = mocks.fireshareReportReviewing.getMockImplementation()!;
  mocks.fireshareReportReviewing.mockImplementationOnce(async (id: string, onlyIfFree: boolean) => {
    const answer = await normal(id, onlyIfFree);
    await waited;
    return answer;
  });
  return release;
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  others.clear();
  mine.clear();
  calls = [];
  tokenQueue = true;
  mocks.listUploadedClips.mockImplementation(async () => ok([]));
  mocks.fireshareReviewStates.mockImplementation(async () => ok({ supported: true, tokenQueue, clips: [] }));
  mocks.fireshareReviewQueue.mockImplementation(async () => ok(["aa", "bb", "cc", "dd"].map(queued)));
  mocks.fireshareReportReviewing.mockReset().mockImplementation(async (id: string, onlyIfFree: boolean) => {
    calls.push(onlyIfFree ? `${id}?` : id);
    const there = others.get(id) ?? [];
    if (!onlyIfFree || there.length === 0) mine.add(id);
    return ok(there);
  });
  mocks.fireshareLeaveReviewing.mockReset().mockImplementation(async (id: string) => {
    calls.push(`-${id}`);
    mine.delete(id);
    return ok(null);
  });
  useFireshare.setState({ config: { url: SERVER, hasToken: true } });
  useReviewStates.setState(useReviewStates.getInitialState(), true);
  await refreshReviewStates();
});
afterEach(async () => {
  setClipEdits(null);
  await closeClipEditor();
  await settle();
  stopReviewPolling();
  vi.useRealTimers();
});

describe("the open clip", () => {
  it("is reported when it opens, renewed every 30 s and withdrawn when it closes", async () => {
    expect(await open("aa")).toBe(true);
    expect(calls).toEqual(["aa?"]);
    await vi.advanceTimersByTimeAsync(2 * RENEW_MS);
    expect(calls).toEqual(["aa?", "aa", "aa"]);
    await closeClipEditor();
    await vi.advanceTimersByTimeAsync(2 * RENEW_MS);
    expect(calls).toEqual(["aa?", "aa", "aa", "-aa"]);
  });

  it("is withdrawn when another one opens", async () => {
    await open("aa");
    await open("bb");
    await settle();
    expect([...mine]).toEqual(["bb"]);
  });

  it("loses the names, and is not reported to the next server, once Fireshare is connected elsewhere", async () => {
    others.set("aa", ["Tim"]);
    void open("aa");
    await settle();
    answerTaken(true);
    await settle();
    await vi.advanceTimersByTimeAsync(RENEW_MS);
    expect(useReviewing.getState().others).toEqual(["Tim"]);
    calls = [];
    useFireshare.getState().setConfig({ url: "https://other.example", hasToken: true });
    expect(useReviewing.getState().others).toEqual([]);
    await refreshReviewStates();
    await vi.advanceTimersByTimeAsync(RENEW_MS);
    await closeClipEditor();
    await settle();
    expect(calls).toEqual([]);
  });

  it("is withdrawn before the app quits, which waits for that, but not for long", async () => {
    await open("aa");
    expect(await leaveToQuit()).toBe(true);
    expect([...mine]).toEqual([]);
    await closeClipEditor();
    await open("bb");
    mocks.fireshareLeaveReviewing.mockImplementationOnce(() => new Promise((r) => setTimeout(() => r(down), 5_000)));
    const quit = vi.fn();
    void leaveToQuit().then(quit);
    await settle();
    expect(quit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(quit).toHaveBeenCalledWith(true);
    await vi.advanceTimersByTimeAsync(2_000);
  });

  /** Quitting, held up by a leave report that is answered when the returned `answer` is called. */
  async function quitting() {
    await open("aa");
    let answer = () => {};
    const normal = mocks.fireshareLeaveReviewing.getMockImplementation()!;
    mocks.fireshareLeaveReviewing.mockImplementationOnce(async (id: string) => {
      await new Promise<void>((r) => (answer = r));
      return normal(id);
    });
    const quit = leaveToQuit();
    await settle();
    return { quit, answer: () => answer() };
  }

  it("asks about an edit made while quitting waits for Fireshare, and reports the clip again if it stays", async () => {
    const { quit, answer } = await quitting();
    unsaved();
    answer();
    await settle();
    expect(leaveAsked()).toBe(true);
    answerLeave(false);
    expect(await quit).toBe(false);
    await settle();
    expect([...mine]).toEqual(["aa"]);
  });

  it("withdraws a clip opened while quitting waits for Fireshare", async () => {
    const { quit, answer } = await quitting();
    const opened = open("bb");
    await settle();
    answer();
    await opened;
    expect(await quit).toBe(true);
    await settle();
    expect([...mine]).toEqual([]);
  });

  it("stays reported when the person stays with an unsaved edit instead of quitting", async () => {
    await open("aa");
    unsaved();
    const quitting = leaveToQuit();
    answerLeave(false);
    expect(await quitting).toBe(false);
    await vi.advanceTimersByTimeAsync(RENEW_MS);
    expect(calls).toEqual(["aa?", "aa"]);
  });

  it("is withdrawn only after a renewal under way was answered", async () => {
    await open("aa");
    const answered = slowReport();
    await vi.advanceTimersByTimeAsync(RENEW_MS);
    await closeClipEditor();
    await settle();
    expect(calls).toEqual(["aa?", "aa"]);
    answered();
    await settle();
    expect(calls).toEqual(["aa?", "aa", "-aa"]);
  });

  it("names who joined, without a question, until they leave", async () => {
    await open("aa");
    others.set("aa", ["Tim"]);
    await vi.advanceTimersByTimeAsync(RENEW_MS);
    expect(useReviewing.getState().others).toEqual(["Tim"]);
    expect(question()).toBeUndefined();
    others.clear();
    await vi.advanceTimersByTimeAsync(RENEW_MS);
    expect(useReviewing.getState().others).toEqual([]);
  });

  it("opens although the report fails, which only the next renewal tries again", async () => {
    mocks.fireshareReportReviewing.mockResolvedValueOnce(down);
    expect(await open("aa")).toBe(true);
    expect(useFireshare.getState().trouble).toBeNull();
    await settle();
    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(RENEW_MS);
    expect(calls).toEqual(["aa"]);
  });

  it("is never reported to a Fireshare that doesn't say it takes reports, nor asked about", async () => {
    const entry = { ...listed("aa"), reviewing: ["Tim"] };
    tokenQueue = false;
    await refreshReviewStates();
    expect(await openClipEditor(entry)).toBe(true);
    await vi.advanceTimersByTimeAsync(2 * RENEW_MS);
    await closeClipEditor();
    await settle();
    expect(calls).toEqual([]);
  });
});

describe("opening a clip someone else has open", () => {
  beforeEach(() => void others.set("bb", ["Tim"]));

  it("asks first; Cancel leaves the clip open before as it was, and nothing is reported or withdrawn", async () => {
    await open("aa");
    const opening = open("bb");
    await settle();
    expect(question()).toEqual(["Tim"]);
    expect(shown()).toBe("aa");
    answerTaken(false);
    expect(await opening).toBe(false);
    await settle();
    expect(question()).toBeUndefined();
    expect(shown()).toBe("aa");
    expect(calls).toEqual(["aa?", "bb?"]);
    expect([...mine]).toEqual(["aa"]);
  });

  it("opens and reports it with Open anyway, and goes on naming the other", async () => {
    const opening = open("bb");
    await settle();
    expect([...mine]).toEqual([]);
    answerTaken(true);
    expect(await opening).toBe(true);
    await settle();
    expect(shown()).toBe("bb");
    expect([...mine]).toEqual(["bb"]);
    expect(useReviewing.getState().others).toEqual(["Tim"]);
  });

  it("asks by what the list said if Fireshare doesn't answer now", async () => {
    await refreshReviewStates();
    mocks.fireshareReportReviewing.mockResolvedValueOnce(down);
    void open("bb");
    await settle();
    expect(question()).toEqual(["Tim"]);
    answerTaken(false);
  });

  it("asks nothing if they have left since the list was read", async () => {
    await refreshReviewStates();
    others.clear();
    expect(await open("bb")).toBe(true);
    expect(listed("bb").reviewing).toEqual([]);
  });

  it("asks about the unsaved edit only after that, never both at once", async () => {
    await open("aa");
    unsaved();
    const opening = open("bb");
    await settle();
    expect([question(), leaveAsked()]).toEqual([["Tim"], false]);
    answerTaken(true);
    await settle();
    expect([question(), leaveAsked()]).toEqual([undefined, true]);
    answerLeave(false);
    expect(await opening).toBe(false);
    await settle();
    expect(shown()).toBe("aa");
    expect([...mine]).toEqual(["aa"]);
  });

  it("gives way to a wish to leave, which may ask for itself", async () => {
    await open("aa");
    unsaved();
    const opening = open("bb");
    await settle();
    void leaveClip();
    expect([question(), leaveAsked()]).toEqual([undefined, true]);
    expect(await opening).toBe(false);
  });
});

describe("opening a free clip", () => {
  it("withdraws the report if the person stays with an unsaved edit", async () => {
    await open("aa");
    unsaved();
    const opening = open("bb");
    await settle();
    answerLeave(false);
    expect(await opening).toBe(false);
    await settle();
    expect([...mine]).toEqual(["aa"]);
  });

  it("opens only the clip clicked last, and withdraws the other", async () => {
    const answered = slowReport();
    const first = open("aa");
    await settle();
    expect(await open("bb")).toBe(true);
    answered();
    expect(await first).toBe(false);
    await settle();
    expect(shown()).toBe("bb");
    expect([...mine]).toEqual(["bb"]);
  });

  it("opens nothing after the editor was closed meanwhile", async () => {
    await open("aa");
    const answered = slowReport();
    const opening = open("bb");
    await settle();
    await closeClipEditor();
    answered();
    expect(await opening).toBe(false);
    await settle();
    expect(shown()).toBeUndefined();
    expect([...mine]).toEqual([]);
  });

  it("asks Fireshare once for a double click", async () => {
    const answered = slowReport();
    const first = open("aa");
    void open("aa");
    answered();
    expect(await first).toBe(true);
    await settle();
    expect(calls).toEqual(["aa?"]);
  });
});

describe("Next clip", () => {
  it("reports the clip below, then opens it", async () => {
    await open("aa");
    expect(await openNextClip()).toBe(true);
    expect(shown()).toBe("bb");
    await settle();
    expect([...mine]).toEqual(["bb"]);
  });

  it("goes on to the one after when a clip was taken since the list was read", async () => {
    await open("aa");
    others.set("bb", ["Tim"]).set("cc", ["Ana"]);
    expect(await openNextClip()).toBe(true);
    expect(shown()).toBe("dd");
    expect(question()).toBeUndefined();
    expect(listed("bb").reviewing).toEqual(["Tim"]);
    await settle();
    expect([...mine]).toEqual(["dd"]);
  });

  it("stays when others have all the clips left, and the list says so", async () => {
    await open("aa");
    for (const id of ["bb", "cc", "dd"]) others.set(id, ["Tim"]);
    expect(await openNextClip()).toBe(false);
    expect(shown()).toBe("aa");
    expect(["bb", "cc", "dd"].map((id) => listed(id).reviewing)).toEqual([["Tim"], ["Tim"], ["Tim"]]);
    expect(reviewQueueNow().count).toBe(4);
  });

  it("opens the next clip when the report fails", async () => {
    await open("aa");
    mocks.fireshareReportReviewing.mockResolvedValueOnce(down);
    expect(await openNextClip()).toBe(true);
    expect(shown()).toBe("bb");
  });

  it("keeps reading the list while a clip is open, to know which are taken", async () => {
    await open("aa");
    others.set("bb", ["Tim"]);
    await vi.advanceTimersByTimeAsync(RENEW_MS);
    expect(listed("bb").reviewing).toEqual(["Tim"]);
  });
});
