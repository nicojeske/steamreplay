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

  describe.each(["unreachable", "serverError"] as const)("after a save that failed as %s", (kind) => {
    const down = () => new IpcError({ kind, message: "Cannot reach the server.", details: "HTTP 502: bad gateway" });
    const refused = () => new IpcError({ kind: "fireshare", message: "You can only edit your own uploads." });
    const minute = 60_000;

    it("keeps the edit and sends it again by itself, until it is stored", async () => {
      const { send, calls } = fakeServer();
      const saver = createAutosaver({ send, correctionId: "c0", delay: 10 });
      saver.edit(body(1));
      await vi.advanceTimersByTimeAsync(10);
      calls[0].reject(down());
      await vi.advanceTimersByTimeAsync(0);
      expect(saver.state()).toMatchObject({ status: "error", error: "Cannot reach the server.", details: "HTTP 502: bad gateway" });
      expect(saver.dirty()).toBe(true);
      await vi.advanceTimersByTimeAsync(minute);
      expect(calls.map((c) => c.body)).toEqual([
        { extends: "c0", ...body(1) },
        { extends: "c0", ...body(1) },
      ]);
      calls[1].resolve({ id: "c0" });
      await vi.advanceTimersByTimeAsync(10 * minute);
      expect(saver.state()).toMatchObject({ status: "saved", error: null });
      expect(saver.dirty()).toBe(false);
      expect(calls).toHaveLength(2);
    });

    it("waits longer after each failure, but never more than a minute", async () => {
      const times: number[] = [];
      const send = vi.fn(() => {
        times.push(Date.now());
        return Promise.reject(down());
      });
      const saver = createAutosaver({ send, correctionId: null, delay: 0 });
      saver.edit(body(1));
      await vi.advanceTimersByTimeAsync(10 * minute);
      const pauses = times.slice(1).map((t, i) => t - times[i]);
      expect(pauses.slice(0, 6)).toEqual([2_000, 5_000, 10_000, 30_000, 60_000, 60_000]);
      saver.dispose();
    });

    it("starts over with short pauses once a save got through", async () => {
      const { send, calls } = fakeServer();
      const saver = createAutosaver({ send, correctionId: "c0", delay: 10 });
      saver.edit(body(1));
      await vi.advanceTimersByTimeAsync(10);
      calls[0].reject(down());
      await vi.advanceTimersByTimeAsync(2_000);
      calls[1].reject(down());
      await vi.advanceTimersByTimeAsync(5_000);
      calls[2].resolve({ id: "c0" });
      saver.edit(body(2));
      await vi.advanceTimersByTimeAsync(10);
      calls[3].reject(down());
      await vi.advanceTimersByTimeAsync(2_000);
      expect(calls).toHaveLength(5);
    });

    it("sends only the newest edit, and says the save failed until that one is stored", async () => {
      const { send, calls } = fakeServer();
      const saver = createAutosaver({ send, correctionId: "c0", delay: 10 });
      saver.edit(body(1));
      await vi.advanceTimersByTimeAsync(10);
      calls[0].reject(down());
      await vi.advanceTimersByTimeAsync(0);
      saver.edit(body(2));
      expect(saver.state().error).toBe("Cannot reach the server.");
      await vi.advanceTimersByTimeAsync(10);
      expect(calls[1].body).toEqual({ extends: "c0", ...body(2) });
      expect(saver.state()).toMatchObject({ status: "saving", error: "Cannot reach the server." });
      calls[1].resolve({ id: "c0" });
      await vi.advanceTimersByTimeAsync(10 * minute);
      expect(calls).toHaveLength(2);
      expect(saver.state()).toMatchObject({ status: "saved", error: null });
    });

    it("sends an edit made while the failing save was in flight, not the older one", async () => {
      const { send, calls } = fakeServer();
      const saver = createAutosaver({ send, correctionId: null, delay: 10 });
      saver.edit(body(1));
      await vi.advanceTimersByTimeAsync(10);
      saver.edit(body(2));
      await vi.advanceTimersByTimeAsync(50);
      calls[0].reject(refused());
      await vi.advanceTimersByTimeAsync(10);
      expect(calls.map((c) => c.body)).toEqual([
        { extends: null, ...body(1) },
        { extends: null, ...body(2) },
      ]);
    });

    it("does not repeat a refused save by itself, but flush sends it", async () => {
      const { send, calls } = fakeServer();
      const saver = createAutosaver({ send, correctionId: "c0", delay: 10 });
      saver.edit(body(1));
      await vi.advanceTimersByTimeAsync(10);
      calls[0].reject(refused());
      await vi.advanceTimersByTimeAsync(10 * minute);
      expect(calls).toHaveLength(1);
      expect(saver.dirty()).toBe(true);
      saver.flush();
      await vi.advanceTimersByTimeAsync(0);
      expect(calls[1].body).toEqual({ extends: "c0", ...body(1) });
    });

    it("flush sends at once instead of waiting for the pause to end", async () => {
      const { send, calls } = fakeServer();
      const saver = createAutosaver({ send, correctionId: "c0", delay: 10 });
      saver.edit(body(1));
      await vi.advanceTimersByTimeAsync(10);
      calls[0].reject(down());
      await vi.advanceTimersByTimeAsync(0);
      saver.flush();
      expect(calls).toHaveLength(2);
      calls[1].resolve({ id: "c0" });
      await vi.advanceTimersByTimeAsync(10 * minute);
      expect(calls).toHaveLength(2);
    });

    it("extends the Correction that the retried save started", async () => {
      const { send, calls } = fakeServer();
      const saver = createAutosaver({ send, correctionId: null, delay: 10 });
      saver.edit(body(1));
      await vi.advanceTimersByTimeAsync(10);
      calls[0].reject(down());
      await vi.advanceTimersByTimeAsync(2_000);
      calls[1].resolve({ id: "c1" });
      await vi.advanceTimersByTimeAsync(0);
      saver.edit(body(2));
      await vi.advanceTimersByTimeAsync(10);
      expect(calls.map((c) => c.body.extends)).toEqual([null, null, "c1"]);
    });

    it("drops the edit and stops when the retry finds the Correction reset", async () => {
      const { send, calls } = fakeServer();
      const onReset = vi.fn();
      const saver = createAutosaver({ send, correctionId: "c0", delay: 10, onReset });
      saver.edit(body(1));
      await vi.advanceTimersByTimeAsync(10);
      calls[0].reject(down());
      await vi.advanceTimersByTimeAsync(2_000);
      calls[1].reject(new IpcError({ kind: "correctionReset", message: "The correction was reset." }));
      await vi.advanceTimersByTimeAsync(10 * minute);
      expect(onReset).toHaveBeenCalledTimes(1);
      expect(saver.state().status).toBe("reset");
      expect(saver.dirty()).toBe(false);
      expect(calls).toHaveLength(2);
    });

    it("settled resolves after the failure, although the edit is kept", async () => {
      const { send, calls } = fakeServer();
      const saver = createAutosaver({ send, correctionId: "c0", delay: 10 });
      const done = vi.fn();
      saver.edit(body(1));
      saver.flush();
      void saver.settled().then(done);
      calls[0].reject(down());
      await vi.advanceTimersByTimeAsync(0);
      expect(done).toHaveBeenCalled();
      expect(saver.dirty()).toBe(true);
    });

    it("sends nothing while held, and goes on once released", async () => {
      const { send, calls } = fakeServer();
      const saver = createAutosaver({ send, correctionId: "c0", delay: 10 });
      saver.edit(body(1));
      await vi.advanceTimersByTimeAsync(10);
      calls[0].reject(down());
      await vi.advanceTimersByTimeAsync(0);
      saver.hold();
      saver.edit(body(2));
      saver.flush();
      await vi.advanceTimersByTimeAsync(10 * minute);
      expect(calls).toHaveLength(1);
      saver.release();
      expect(calls[1].body).toEqual({ extends: "c0", ...body(2) });
    });
  });

  it("does nothing more once disposed: no retry, no callback for a late answer", async () => {
    const { send, calls } = fakeServer();
    const onChange = vi.fn();
    const onReset = vi.fn();
    const saver = createAutosaver({ send, correctionId: "c0", delay: 10, onChange, onReset });
    saver.edit(body(1));
    await vi.advanceTimersByTimeAsync(10);
    saver.edit(body(2));
    saver.dispose();
    onChange.mockClear();
    const settled = vi.fn();
    void saver.settled().then(settled);
    calls[0].reject(new IpcError({ kind: "correctionReset", message: "The correction was reset." }));
    await vi.advanceTimersByTimeAsync(600_000);
    expect(calls).toHaveLength(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(onReset).not.toHaveBeenCalled();
    expect(saver.dirty()).toBe(false);
    expect(settled).toHaveBeenCalled();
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
