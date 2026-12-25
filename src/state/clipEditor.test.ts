import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QueueEntry } from "../lib/reviewQueue";
import { answerLeave, closeClipEditor, leaveClip, openClipEditor, setClipEdits, useClipEditor, type ClipEdits } from "./clipEditor";
import { useUi } from "./ui";

const entry = (videoId: string): QueueEntry => ({
  videoId,
  url: `https://clips.example.com/w/${videoId}`,
  title: videoId,
  uploader: null,
  own: true,
  game: null,
  duration: null,
  edited: false,
  reviewing: [],
  recording: "rec",
  clipPath: null,
  place: 0,
});

/** The open editor's edits: all stored unless said otherwise. */
const edits = (patch: Partial<ClipEdits> = {}): ClipEdits => ({ stored: true, error: null, reset: false, finishTyping: vi.fn(), flush: vi.fn(), discard: vi.fn(), ...patch });
const failed = (patch: Partial<ClipEdits> = {}) => edits({ stored: false, error: "Cannot reach the server.", ...patch });

const shown = () => useClipEditor.getState().entry?.videoId;
const asking = () => useClipEditor.getState().asking;
const tick = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  useClipEditor.setState({ entry: entry("aa"), edits: edits(), asking: false });
});
afterEach(() => {
  answerLeave(false);
  vi.useRealTimers();
});

describe("opening a clip", () => {
  it("switches the Jobs panel to To review, and leaves a hidden one hidden", async () => {
    useUi.getState().set({ jobsTab: "jobs", jobsOpen: false });
    await openClipEditor(entry("bb"));
    expect(useUi.getState()).toMatchObject({ jobsTab: "review", jobsOpen: false });
  });

  it("switches nothing if the clip open now stays", async () => {
    useUi.getState().set({ jobsTab: "jobs" });
    setClipEdits(failed());
    const opening = openClipEditor(entry("bb"));
    answerLeave(false);
    await opening;
    expect(useUi.getState().jobsTab).toBe("jobs");
  });

  it("keeps the Highlights / Moments tab for the way back", async () => {
    useUi.getState().set({ topTab: "moments" });
    await openClipEditor(entry("bb"));
    await closeClipEditor();
    expect(useUi.getState().topTab).toBe("moments");
  });
});

describe("leaving the clip editor", () => {
  it("closes the clip without a question when everything is stored", async () => {
    expect(await closeClipEditor()).toBe(true);
    expect(shown()).toBeUndefined();
  });

  it("does not ask before the transcript is loaded, or with no clip open", async () => {
    setClipEdits(null);
    expect(await leaveClip()).toBe(true);
    useClipEditor.setState({ entry: null });
    expect(await openClipEditor(entry("bb"))).toBe(true);
    expect(shown()).toBe("bb");
  });

  it("asks while a save has failed, and stays with Keep editing", async () => {
    const open = failed();
    setClipEdits(open);
    const leaving = openClipEditor(entry("bb"));
    expect(asking()).toBe(true);
    answerLeave(false);
    expect(await leaving).toBe(false);
    expect(asking()).toBe(false);
    expect(shown()).toBe("aa");
    expect(open.discard).not.toHaveBeenCalled();
  });

  it("drops the edit and goes on with Discard", async () => {
    const open = failed();
    setClipEdits(open);
    const leaving = openClipEditor(entry("bb"));
    answerLeave(true);
    expect(await leaving).toBe(true);
    expect(open.discard).toHaveBeenCalledTimes(1);
    expect(shown()).toBe("bb");
  });

  it("stores the last edit first, then leaves without a question", async () => {
    const open = edits({ stored: false });
    setClipEdits(open);
    const leaving = closeClipEditor();
    expect(open.flush).toHaveBeenCalledTimes(1);
    await tick();
    expect(shown()).toBe("aa");
    setClipEdits(edits());
    expect(await leaving).toBe(true);
    expect(asking()).toBe(false);
    expect(shown()).toBeUndefined();
  });

  it("asks when that last save fails", async () => {
    setClipEdits(edits({ stored: false }));
    const leaving = closeClipEditor();
    expect(asking()).toBe(false);
    setClipEdits(failed());
    expect(asking()).toBe(true);
    answerLeave(false);
    expect(await leaving).toBe(false);
    expect(shown()).toBe("aa");
  });

  it("asks when the last save takes long", async () => {
    setClipEdits(edits({ stored: false }));
    void closeClipEditor();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(asking()).toBe(true);
  });

  it("leaves by itself when the edit is stored while the question is open", async () => {
    const open = failed();
    setClipEdits(open);
    const leaving = closeClipEditor();
    setClipEdits(edits());
    expect(await leaving).toBe(true);
    expect(asking()).toBe(false);
    expect(open.discard).not.toHaveBeenCalled();
  });

  it("stays when the Correction was reset meanwhile, so the notice is seen", async () => {
    setClipEdits(edits({ stored: false }));
    const leaving = closeClipEditor();
    setClipEdits(edits({ reset: true }));
    expect(await leaving).toBe(false);
    expect(shown()).toBe("aa");
  });

  it("follows only the newest wish to leave", async () => {
    setClipEdits(failed());
    const first = openClipEditor(entry("bb"));
    const second = openClipEditor(entry("cc"));
    expect(await first).toBe(false);
    expect(asking()).toBe(true);
    answerLeave(true);
    expect(await second).toBe(true);
    expect(shown()).toBe("cc");
  });

  it("does not ask to open the clip that is open already", async () => {
    setClipEdits(failed());
    expect(await openClipEditor({ ...entry("aa"), title: "renamed" })).toBe(true);
    expect(asking()).toBe(false);
    expect(useClipEditor.getState().entry?.title).toBe("renamed");
  });

  it("takes text still in a word's field as an edit", async () => {
    const typed = edits({ stored: false });
    const open = edits({ finishTyping: () => setClipEdits(typed) });
    setClipEdits(open);
    void closeClipEditor();
    expect(typed.flush).toHaveBeenCalledTimes(1);
    await tick();
    expect(shown()).toBe("aa");
  });
});
