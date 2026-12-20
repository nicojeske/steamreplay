import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CorrectionSave } from "../bindings";
import { IpcError } from "./ipc";
import { createAutosaver } from "./correctionAutosave";
import { fromTranscript, record, redo, startSession, toSave, undo, editWord, type SaveBody } from "./correctionModel";

const body = (n: number): SaveBody => ({ words: [{ text: `v${n}`, start: 0, end: 1, speaker: "speaker_0", logprob: null }], persons: {} });

type Call = { body: CorrectionSave; resolve: (meta: { id: string }) => void; reject: (e: unknown) => void };

// A send() whose calls stay pending until the test settles them.
const fakeServer = () => {
  const calls: Call[] = [];
  const send = vi.fn((b: CorrectionSave) => new Promise<{ id: string }>((resolve, reject) => calls.push({ body: b, resolve, reject })));
  return { send, calls };
};

describe("createAutosaver", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("sends one whole save a while after the last edit, starting a Correction", async () => {
    const { send, calls } = fakeServer();
    const saver = createAutosaver({ send, correctionId: null, delay: 1500 });
    saver.edit(body(1));
    await vi.advanceTimersByTimeAsync(1000);
    saver.edit(body(2));
    await vi.advanceTimersByTimeAsync(1000);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(calls.map((c) => c.body)).toEqual([{ extends: null, ...body(2) }]);
  });

  it("extends the Correction it started, or the one the editor opened with", async () => {
    const { send, calls } = fakeServer();
    const saver = createAutosaver({ send, correctionId: "c0", delay: 10 });
    saver.edit(body(1));
    await vi.advanceTimersByTimeAsync(10);
    expect(calls[0].body.extends).toBe("c0");
    calls[0].resolve({ id: "c0" });
    await vi.advanceTimersByTimeAsync(0);
    expect(saver.state().status).toBe("saved");
  });

  it("holds an edit made while a save is in flight, then extends the id that save returned", async () => {
    const { send, calls } = fakeServer();
    const saver = createAutosaver({ send, correctionId: null, delay: 10 });
    saver.edit(body(1));
    await vi.advanceTimersByTimeAsync(10);
    saver.edit(body(2));
    await vi.advanceTimersByTimeAsync(50);
    expect(calls).toHaveLength(1);
    calls[0].resolve({ id: "c1" });
    await vi.advanceTimersByTimeAsync(10);
    expect(calls.map((c) => c.body)).toEqual([
      { extends: null, ...body(1) },
      { extends: "c1", ...body(2) },
    ]);
  });

  it("reports a reset refusal once and sends nothing more", async () => {
    const { send, calls } = fakeServer();
    const onReset = vi.fn();
    const saver = createAutosaver({ send, correctionId: "c0", delay: 10, onReset });
    saver.edit(body(1));
    await vi.advanceTimersByTimeAsync(10);
    saver.edit(body(2));
    calls[0].reject(new IpcError({ kind: "correctionReset", message: "The correction was reset." }));
    await vi.advanceTimersByTimeAsync(50);
    expect(onReset).toHaveBeenCalledTimes(1);
    expect(saver.state().status).toBe("reset");
    saver.edit(body(3));
    await vi.advanceTimersByTimeAsync(50);
    expect(calls).toHaveLength(1);
  });

  it("shows Fireshare's refusal for missing rights, and saves again on the next edit", async () => {
    const { send, calls } = fakeServer();
    const saver = createAutosaver({ send, correctionId: null, delay: 10 });
    saver.edit(body(1));
    await vi.advanceTimersByTimeAsync(10);
    calls[0].reject(new IpcError({ kind: "fireshare", message: "You can only edit your own uploads." }));
    await vi.advanceTimersByTimeAsync(0);
    expect(saver.state()).toMatchObject({ status: "error", error: "You can only edit your own uploads." });
    saver.edit(body(2));
    await vi.advanceTimersByTimeAsync(10);
    expect(calls).toHaveLength(2);
  });

  it("flush sends a pending edit at once", async () => {
    const { send, calls } = fakeServer();
    const saver = createAutosaver({ send, correctionId: null, delay: 1500 });
    saver.edit(body(1));
    saver.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);
  });

  it("settled resolves once the last edit is stored", async () => {
    const { send, calls } = fakeServer();
    const saver = createAutosaver({ send, correctionId: null, delay: 10 });
    const done = vi.fn();
    saver.edit(body(1));
    saver.flush();
    void saver.settled().then(done);
    await vi.advanceTimersByTimeAsync(0);
    expect(done).not.toHaveBeenCalled();
    calls[0].resolve({ id: "c1" });
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalled();
    const idle = vi.fn();
    void saver.settled().then(idle);
    await vi.advanceTimersByTimeAsync(0);
    expect(idle).toHaveBeenCalled();
  });

  it("is dirty while an edit is not yet stored", async () => {
    const { send, calls } = fakeServer();
    const saver = createAutosaver({ send, correctionId: null, delay: 10 });
    expect(saver.dirty()).toBe(false);
    saver.edit(body(1));
    expect(saver.dirty()).toBe(true);
    await vi.advanceTimersByTimeAsync(10);
    expect(saver.dirty()).toBe(true);
    calls[0].resolve({ id: "c1" });
    await vi.advanceTimersByTimeAsync(0);
    expect(saver.dirty()).toBe(false);
  });

  it("saves a redone doc like any edit", async () => {
    const { send, calls } = fakeServer();
    const saver = createAutosaver({ send, correctionId: "c0", delay: 10 });
    const doc = fromTranscript({
      words: [{ text: "hello", start: 0, end: 1, speaker: "speaker_0", logprob: null }],
      turns: [],
    } as never);
    let s = record(startSession(doc), editWord(doc, "w0", "world"));
    s = undo(s);
    saver.edit(toSave(s.doc));
    await vi.advanceTimersByTimeAsync(10);
    calls[0].resolve({ id: "c0" });
    await vi.advanceTimersByTimeAsync(0);
    s = redo(s);
    saver.edit(toSave(s.doc));
    await vi.advanceTimersByTimeAsync(10);
    expect(calls[1].body.words.map((w) => w.text)).toEqual(["world"]);
  });
});
