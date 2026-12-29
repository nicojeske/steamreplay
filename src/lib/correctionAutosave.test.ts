import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClipTranscript, CorrectionSave, SavedCorrection } from "../bindings";
import { IpcError } from "./ipc";
import { createAutosaver, loadedTranscription } from "./correctionAutosave";
import { deleteWords, editWord, fromTranscript, mergeSpeakers, moveWords, record, redo, setPerson, startSession, toSave, undo, type Doc, type SaveBody } from "./correctionModel";

const body = (n: number): SaveBody => ({ words: [{ text: `v${n}`, start: 0, end: 1, speaker: "speaker_0", logprob: null }], persons: {} });

/** Fireshare's answer to a save; `revision` `null`: one that keeps none. */
const saved = (id: string, revision: number | null = 1, keptPersons: Record<string, number> = {}): SavedCorrection => ({
  correction: { id, revision, createdAt: null, savedBy: null, savedAt: null },
  keptPersons,
});
/** The Correction an editor opened with. */
const opened = (revision: number | null = 1) => ({ id: "c0", revision });
/** A save as sent: what it extends at which revision, and the body. */
const sent = (extending: string | null, revision: number | null, n: number) => ({ extends: extending, revision, transcription: null, untouched: [], ...body(n) });

type Call = { body: CorrectionSave; resolve: (answer: SavedCorrection) => void; reject: (e: unknown) => void };

// A send() whose calls stay pending until the test settles them.
const fakeServer = () => {
  const calls: Call[] = [];
  const send = vi.fn((b: CorrectionSave) => new Promise<SavedCorrection>((resolve, reject) => calls.push({ body: b, resolve, reject })));
  return { send, calls };
};

describe("createAutosaver", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("sends one whole save a while after the last edit, starting a Correction", async () => {
    const { send, calls } = fakeServer();
    const saver = createAutosaver({ send, correction: null, delay: 1500 });
    saver.edit(body(1));
    await vi.advanceTimersByTimeAsync(1000);
    saver.edit(body(2));
    await vi.advanceTimersByTimeAsync(1000);
    expect(send).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(calls.map((c) => c.body)).toEqual([sent(null, null, 2)]);
  });

  it("extends the Correction it started, or the one the editor opened with", async () => {
    const { send, calls } = fakeServer();
    const saver = createAutosaver({ send, correction: opened(), delay: 10 });
    saver.edit(body(1));
    await vi.advanceTimersByTimeAsync(10);
    expect(calls[0].body.extends).toBe("c0");
    calls[0].resolve(saved("c0"));
    await vi.advanceTimersByTimeAsync(0);
    expect(saver.state().status).toBe("saved");
  });

  it("holds an edit made while a save is in flight, then extends the id that save returned", async () => {
    const { send, calls } = fakeServer();
    const saver = createAutosaver({ send, correction: null, delay: 10 });
    saver.edit(body(1));
    await vi.advanceTimersByTimeAsync(10);
    saver.edit(body(2));
    await vi.advanceTimersByTimeAsync(50);
    expect(calls).toHaveLength(1);
    calls[0].resolve(saved("c1"));
    await vi.advanceTimersByTimeAsync(10);
    expect(calls.map((c) => c.body)).toEqual([
      sent(null, null, 1),
      sent("c1", 1, 2),
    ]);
  });

  it("states the revision it is based on, then the one each answer gives", async () => {
    const { send, calls } = fakeServer();
    const saver = createAutosaver({ send, correction: opened(3), delay: 10 });
    saver.edit(body(1));
    await vi.advanceTimersByTimeAsync(10);
    calls[0].resolve(saved("c0", 4));
    await vi.advanceTimersByTimeAsync(0);
    saver.edit(body(2));
    await vi.advanceTimersByTimeAsync(10);
    expect(calls.map((c) => c.body)).toEqual([sent("c0", 3, 1), sent("c0", 4, 2)]);
    expect(saver.base()).toEqual({ id: "c0", revision: 4 });
  });

  it("states no revision to a Fireshare that keeps none", async () => {
    const { send, calls } = fakeServer();
    const onKept = vi.fn();
    const saver = createAutosaver({ send, correction: null, persons: { speaker_0: 3 }, delay: 10, onKept });
    saver.edit({ ...body(1), persons: { speaker_0: 3 } });
    await vi.advanceTimersByTimeAsync(10);
    calls[0].resolve(saved("c1", null));
    await vi.advanceTimersByTimeAsync(0);
    saver.edit({ ...body(2), persons: { speaker_0: 3 } });
    await vi.advanceTimersByTimeAsync(10);
    expect(calls[1].body).toMatchObject({ extends: "c1", revision: null, persons: { speaker_0: 3 } });
    expect(onKept).not.toHaveBeenCalled();
  });

  describe("starting a Correction", () => {
    const spoken = (n: number, persons: Record<string, number | null>) => ({ ...body(n), persons });

    it("says which names the editor did not change", async () => {
      const { send, calls } = fakeServer();
      const saver = createAutosaver({ send, correction: null, persons: { speaker_0: 3 }, delay: 10 });
      saver.edit(spoken(1, { speaker_0: 3 }));
      await vi.advanceTimersByTimeAsync(10);
      expect(calls[0].body).toEqual({ extends: null, revision: null, transcription: null, ...spoken(1, { speaker_0: 3 }), untouched: ["speaker_0"] });
    });

    it("counts a name stored by itself as known to Fireshare", async () => {
      const { send, calls } = fakeServer();
      const saver = createAutosaver({ send, correction: null, persons: {}, delay: 10 });
      saver.named("speaker_0", 2);
      saver.edit(spoken(1, { speaker_0: 2 }));
      await vi.advanceTimersByTimeAsync(10);
      expect(calls[0].body.untouched).toEqual(["speaker_0"]);
    });

    it("takes the names Fireshare kept into the edit that waits and every later one", async () => {
      const { send, calls } = fakeServer();
      const onKept = vi.fn();
      const saver = createAutosaver({ send, correction: null, persons: { speaker_0: 3 }, delay: 10, onKept });
      saver.edit(spoken(1, { speaker_0: 3 }));
      await vi.advanceTimersByTimeAsync(10);
      saver.edit(spoken(2, { speaker_0: 3 }));
      // Meanwhile somebody cleared speaker_0 and named speaker_1.
      calls[0].resolve(saved("c1", 1, { speaker_1: 5 }));
      await vi.advanceTimersByTimeAsync(0);
      expect(calls[1].body).toEqual({ extends: "c1", revision: 1, transcription: null, ...spoken(2, { speaker_1: 5 }), untouched: [] });
      const adopt = onKept.mock.calls[0][0] as (persons: Record<string, number | null>) => unknown;
      expect(adopt({ speaker_0: 3 })).toEqual({ speaker_1: 5 });
    });
  });

  describe("on a clip loaded from a Fireshare that names its transcriptions", () => {
    const loaded = (transcription: string | null): ClipTranscript => ({ language: null, speakers: [], words: [], fromTracks: false, correction: null, transcription });
    /** The first save of an editor that loaded `transcript`, and the one after it. */
    const twoSaves = async (transcript: ClipTranscript | null) => {
      const { send, calls } = fakeServer();
      const saver = createAutosaver({ send, correction: null, transcription: loadedTranscription(transcript), delay: 10 });
      saver.edit(body(1));
      await vi.advanceTimersByTimeAsync(10);
      calls[0].resolve(saved("c1"));
      await vi.advanceTimersByTimeAsync(0);
      saver.edit(body(2));
      await vi.advanceTimersByTimeAsync(10);
      return calls.map((c) => c.body);
    };

    it("starts a Correction with the transcription it loaded, and doesn't state it again", async () => {
      const [first, second] = await twoSaves(loaded("9f2c"));
      expect(first).toEqual({ ...sent(null, null, 1), transcription: { id: "9f2c" } });
      expect(second).toEqual(sent("c1", 1, 2));
    });

    it("states null for a clip that had no transcript", async () => {
      expect((await twoSaves(null))[0].transcription).toEqual({ id: null });
    });

    it("states nothing when Fireshare named none", async () => {
      expect((await twoSaves(loaded(null)))[0].transcription).toBeNull();
    });
  });

  describe("the Recorder's name on a Transcript made from the Tracks", () => {
    type Names = Record<string, number | null>;
    const says = (persons: Names, speakers = ["mic", "speaker_1"]): SaveBody => ({
      words: speakers.map((speaker, i) => ({ text: `w${i}`, start: i, end: i + 1, speaker, logprob: null })),
      persons,
    });
    /** A saver whose saves are stored at once; `store` makes an edit and gives what was sent about Persons. */
    const editor = (options: { correction?: { id: string; revision: number } | null; persons?: Names; fromTracks?: boolean; keptPersons?: Record<string, number> } = {}) => {
      const { correction = { id: "c0", revision: 1 }, persons = {}, fromTracks = true, keptPersons = {} } = options;
      let revision = correction?.revision ?? 0;
      const sent: CorrectionSave[] = [];
      const send = (save: CorrectionSave) => {
        sent.push(save);
        return Promise.resolve(saved("c0", ++revision, save.extends === null ? keptPersons : {}));
      };
      const saver = createAutosaver({ send, correction, persons, fromTracks, delay: 10 });
      const store = async (body: SaveBody) => {
        saver.edit(body);
        await vi.advanceTimersByTimeAsync(10);
        return sent[sent.length - 1].persons;
      };
      return { saver, sent, store };
    };

    it("is stated as null once cleared, and left out from then on", async () => {
      const { store } = editor({ persons: { mic: 1, speaker_1: 2 } });
      expect(await store(says({ speaker_1: 2 }))).toEqual({ mic: null, speaker_1: 2 });
      expect(await store(says({ speaker_1: 2 }))).toEqual({ speaker_1: 2 });
    });

    it("is left out while only words change, also after it was named", async () => {
      const { store } = editor({ persons: { mic: 1 } });
      expect(await store(says({ mic: 1 }))).toEqual({});
      expect(await store(says({ mic: 3 }))).toEqual({ mic: 3 });
      expect(await store(says({ mic: 3 }))).toEqual({});
    });

    it("comes back when the clearing is undone after the save, and is never touched when undone before", async () => {
      const after = editor({ persons: { mic: 1 } });
      expect(await after.store(says({}))).toEqual({ mic: null });
      expect(await after.store(says({ mic: 1 }))).toEqual({ mic: 1 });

      const before = editor({ persons: { mic: 1 } });
      before.saver.edit(says({}));
      expect(await before.store(says({ mic: 1 }))).toEqual({});
      expect(before.sent).toHaveLength(1);
    });

    it("comes back when the clearing is undone while its save is on the way", async () => {
      const { send, calls } = fakeServer();
      const saver = createAutosaver({ send, correction: opened(), persons: { mic: 1 }, fromTracks: true, delay: 10 });
      saver.edit(says({}));
      await vi.advanceTimersByTimeAsync(10);
      saver.edit(says({ mic: 1 }));
      calls[0].resolve(saved("c0", 2));
      await vi.advanceTimersByTimeAsync(10);
      expect(calls.map((c) => c.body.persons)).toEqual([{ mic: null }, { mic: 1 }]);
    });

    it("is stated again when the save that changed it failed", async () => {
      const { send, calls } = fakeServer();
      const saver = createAutosaver({ send, correction: opened(), persons: { mic: 1 }, fromTracks: true, delay: 10 });
      saver.edit(says({}));
      await vi.advanceTimersByTimeAsync(10);
      calls[0].reject(new IpcError({ kind: "serverError", message: "Busy." }));
      await vi.advanceTimersByTimeAsync(2_000);
      expect(calls.map((c) => c.body.persons)).toEqual([{ mic: null }, { mic: null }]);
    });

    it("counts what the first save said, a name stored by itself and one Fireshare kept as known", async () => {
      const cleared = editor({ correction: null, persons: { mic: 1 } });
      expect(await cleared.store(says({}))).toEqual({ mic: null });
      expect(await cleared.store(says({}))).toEqual({});
      expect(await cleared.store(says({ mic: 1 }))).toEqual({ mic: 1 });

      const alone = editor({ correction: null, keptPersons: { mic: 2 } });
      alone.saver.named("mic", 2);
      await alone.store(says({ mic: 2 }));
      expect(alone.sent[0].untouched).toEqual(["mic"]);
      expect(await alone.store(says({ mic: 2 }))).toEqual({});

      const kept = editor({ correction: null, persons: { mic: 1 }, keptPersons: { mic: 4 } });
      await kept.store(says({ mic: 1 }));
      expect(await kept.store(says({ mic: 4 }))).toEqual({});
    });

    it("says nothing when the Recorder was merged away, so the Recorder stays who it is", async () => {
      const { store } = editor({ persons: { mic: 1, speaker_1: 2 } });
      expect(await store(says({ speaker_1: 1 }, ["speaker_1"]))).toEqual({ speaker_1: 1 });
    });

    it("goes along for a Recorder without words, who would be gone from the clip otherwise", async () => {
      const { store } = editor({ persons: { mic: 1 } });
      expect(await store(says({ mic: 1 }, ["speaker_1"]))).toEqual({ mic: 1 });
    });

    /** The editor's doc with the Recorder, Person 1, and Speaker 1, Person 2, and what it saves after `ops`. */
    const loaded = fromTranscript({
      language: null,
      speakers: ["mic", "speaker_1"].map((label, i) => ({ label, name: null, personId: i + 1, status: "confirmed" as const, score: null, hasVoice: true, chosen: false })),
      words: ["mic", "speaker_1"].map((speaker, i) => ({ text: `w${i}`, start: i, end: i + 1, speaker, logprob: null, unsure: false })),
      fromTracks: true,
      correction: null,
      transcription: "t1",
    });
    const after = (...ops: ((doc: Doc) => Doc)[]) => toSave(ops.reduce((doc, op) => op(doc), loaded));
    const clear = (doc: Doc) => setPerson(doc, "mic", null);
    const deleteTheirs = (doc: Doc) => deleteWords(doc, ["w0"]);
    const moveTheirs = (doc: Doc) => moveWords(doc, ["w0"], "speaker_1");
    const mergeAway = (doc: Doc) => mergeSpeakers(doc, "mic", "speaker_1", 2);
    const names = { mic: 1, speaker_1: 2 };

    it.each([
      ["deleted", deleteTheirs],
      ["moved away", moveTheirs],
      ["merged away with their Speaker", mergeAway],
    ])("is stated as null when the Recorder's words are %s before the clearing is saved", async (_, gone) => {
      for (const correction of [undefined, null]) {
        const { store } = editor({ correction, persons: names });
        expect(await store(after(clear, gone))).toEqual({ mic: null, speaker_1: 2 });
      }
    });

    it("is stated as null when their words go while the clearing's save fails", async () => {
      const { send, calls } = fakeServer();
      const saver = createAutosaver({ send, correction: opened(), persons: names, fromTracks: true, delay: 10 });
      saver.edit(after(clear));
      await vi.advanceTimersByTimeAsync(10);
      calls[0].reject(new IpcError({ kind: "serverError", message: "Busy." }));
      await vi.advanceTimersByTimeAsync(0);
      saver.edit(after(clear, deleteTheirs));
      await vi.advanceTimersByTimeAsync(10);
      expect(calls[1].body.persons).toEqual({ mic: null, speaker_1: 2 });
    });

    it("says nothing of a clearing that is undone, or named over", async () => {
      const { store } = editor({ persons: names });
      expect(await store(after(clear, (doc) => setPerson(doc, "mic", 1), mergeAway))).toEqual({ speaker_1: 2 });
      expect(await store(toSave(undo(record(startSession(loaded), clear(loaded))).doc))).toEqual({ speaker_1: 2 });
    });

    it("goes without the Recorder's words, as null when cleared and then undoing brings the name back", async () => {
      const { store } = editor({ persons: names });
      const session = record(record(startSession(loaded), clear(loaded)), deleteTheirs(clear(loaded)));
      expect(await store(toSave(session.doc))).toEqual({ mic: null, speaker_1: 2 });
      expect(await store(toSave(undo(session).doc))).toEqual({ speaker_1: 2 });
      expect(await store(toSave(undo(undo(session)).doc))).toEqual({ mic: 1, speaker_1: 2 });
    });

    it("is left out for a Recorder without words whom nobody named", async () => {
      for (const correction of [undefined, null]) {
        const { store } = editor({ correction, persons: { mic: null, speaker_1: 2 } });
        expect(await store(says({ mic: null, speaker_1: 2 }, ["speaker_1"]))).toEqual({ speaker_1: 2 });
      }
    });

    it("is sent as it is on any other Transcript", async () => {
      const { store } = editor({ persons: { mic: 1 }, fromTracks: false });
      expect(await store(says({ mic: 1 }))).toEqual({ mic: 1 });
      expect(await store(says({}))).toEqual({});
    });
  });

  describe.each([
    ["was reset", new IpcError({ kind: "correctionReset", message: "The correction was reset." })],
    ["is outdated", new IpcError({ kind: "correctionOutdated", message: "Changed.", changedBy: { name: "Tim", byYou: false, at: null } })],
    ["was made on an older transcription", new IpcError({ kind: "transcriptOutdated", message: "Transcribed again." })],
  ])("when the Correction %s", (_, refusal) => {
    it("reports the refusal once and sends nothing more", async () => {
      const { send, calls } = fakeServer();
      const onRefused = vi.fn();
      const saver = createAutosaver({ send, correction: opened(), delay: 10, onRefused });
      saver.edit(body(1));
      await vi.advanceTimersByTimeAsync(10);
      saver.edit(body(2));
      calls[0].reject(refusal);
      await vi.advanceTimersByTimeAsync(600_000);
      expect(onRefused).toHaveBeenCalledTimes(1);
      expect(onRefused).toHaveBeenCalledWith(refusal);
      expect(saver.state().status).toBe("refused");
      expect(saver.dirty()).toBe(false);
      saver.edit(body(3));
      await vi.advanceTimersByTimeAsync(50);
      expect(calls).toHaveLength(1);
    });
  });

  it("shows Fireshare's refusal for missing rights, and saves again on the next edit", async () => {
    const { send, calls } = fakeServer();
    const saver = createAutosaver({ send, correction: null, delay: 10 });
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
      const saver = createAutosaver({ send, correction: opened(), delay: 10 });
      saver.edit(body(1));
      await vi.advanceTimersByTimeAsync(10);
      calls[0].reject(down());
      await vi.advanceTimersByTimeAsync(0);
      expect(saver.state()).toMatchObject({ status: "error", error: "Cannot reach the server.", details: "HTTP 502: bad gateway" });
      expect(saver.dirty()).toBe(true);
      await vi.advanceTimersByTimeAsync(minute);
      expect(calls.map((c) => c.body)).toEqual([
        sent("c0", 1, 1),
        sent("c0", 1, 1),
      ]);
      calls[1].resolve(saved("c0"));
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
      const saver = createAutosaver({ send, correction: null, delay: 0 });
      saver.edit(body(1));
      await vi.advanceTimersByTimeAsync(10 * minute);
      const pauses = times.slice(1).map((t, i) => t - times[i]);
      expect(pauses.slice(0, 6)).toEqual([2_000, 5_000, 10_000, 30_000, 60_000, 60_000]);
      saver.dispose();
    });

    it("starts over with short pauses once a save got through", async () => {
      const { send, calls } = fakeServer();
      const saver = createAutosaver({ send, correction: opened(), delay: 10 });
      saver.edit(body(1));
      await vi.advanceTimersByTimeAsync(10);
      calls[0].reject(down());
      await vi.advanceTimersByTimeAsync(2_000);
      calls[1].reject(down());
      await vi.advanceTimersByTimeAsync(5_000);
      calls[2].resolve(saved("c0"));
      saver.edit(body(2));
      await vi.advanceTimersByTimeAsync(10);
      calls[3].reject(down());
      await vi.advanceTimersByTimeAsync(2_000);
      expect(calls).toHaveLength(5);
    });

    it("sends only the newest edit, and says the save failed until that one is stored", async () => {
      const { send, calls } = fakeServer();
      const saver = createAutosaver({ send, correction: opened(), delay: 10 });
      saver.edit(body(1));
      await vi.advanceTimersByTimeAsync(10);
      calls[0].reject(down());
      await vi.advanceTimersByTimeAsync(0);
      saver.edit(body(2));
      expect(saver.state().error).toBe("Cannot reach the server.");
      await vi.advanceTimersByTimeAsync(10);
      expect(calls[1].body).toEqual(sent("c0", 1, 2));
      expect(saver.state()).toMatchObject({ status: "saving", error: "Cannot reach the server." });
      calls[1].resolve(saved("c0"));
      await vi.advanceTimersByTimeAsync(10 * minute);
      expect(calls).toHaveLength(2);
      expect(saver.state()).toMatchObject({ status: "saved", error: null });
    });

    it("sends an edit made while the failing save was in flight, not the older one", async () => {
      const { send, calls } = fakeServer();
      const saver = createAutosaver({ send, correction: null, delay: 10 });
      saver.edit(body(1));
      await vi.advanceTimersByTimeAsync(10);
      saver.edit(body(2));
      await vi.advanceTimersByTimeAsync(50);
      calls[0].reject(refused());
      await vi.advanceTimersByTimeAsync(10);
      expect(calls.map((c) => c.body)).toEqual([
        sent(null, null, 1),
        sent(null, null, 2),
      ]);
    });

    it("does not repeat a refused save by itself, but flush sends it", async () => {
      const { send, calls } = fakeServer();
      const saver = createAutosaver({ send, correction: opened(), delay: 10 });
      saver.edit(body(1));
      await vi.advanceTimersByTimeAsync(10);
      calls[0].reject(refused());
      await vi.advanceTimersByTimeAsync(10 * minute);
      expect(calls).toHaveLength(1);
      expect(saver.dirty()).toBe(true);
      saver.flush();
      await vi.advanceTimersByTimeAsync(0);
      expect(calls[1].body).toEqual(sent("c0", 1, 1));
    });

    it("flush sends at once instead of waiting for the pause to end", async () => {
      const { send, calls } = fakeServer();
      const saver = createAutosaver({ send, correction: opened(), delay: 10 });
      saver.edit(body(1));
      await vi.advanceTimersByTimeAsync(10);
      calls[0].reject(down());
      await vi.advanceTimersByTimeAsync(0);
      saver.flush();
      expect(calls).toHaveLength(2);
      calls[1].resolve(saved("c0"));
      await vi.advanceTimersByTimeAsync(10 * minute);
      expect(calls).toHaveLength(2);
    });

    it("extends the Correction that the retried save started", async () => {
      const { send, calls } = fakeServer();
      const saver = createAutosaver({ send, correction: null, delay: 10 });
      saver.edit(body(1));
      await vi.advanceTimersByTimeAsync(10);
      calls[0].reject(down());
      await vi.advanceTimersByTimeAsync(2_000);
      calls[1].resolve(saved("c1"));
      await vi.advanceTimersByTimeAsync(0);
      saver.edit(body(2));
      await vi.advanceTimersByTimeAsync(10);
      expect(calls.map((c) => c.body.extends)).toEqual([null, null, "c1"]);
    });

    it("drops the edit and stops when the retry finds the Correction reset", async () => {
      const { send, calls } = fakeServer();
      const onRefused = vi.fn();
      const saver = createAutosaver({ send, correction: opened(), delay: 10, onRefused });
      saver.edit(body(1));
      await vi.advanceTimersByTimeAsync(10);
      calls[0].reject(down());
      await vi.advanceTimersByTimeAsync(2_000);
      calls[1].reject(new IpcError({ kind: "correctionReset", message: "The correction was reset." }));
      await vi.advanceTimersByTimeAsync(10 * minute);
      expect(onRefused).toHaveBeenCalledTimes(1);
      expect(saver.state().status).toBe("refused");
      expect(saver.dirty()).toBe(false);
      expect(calls).toHaveLength(2);
    });

    it("settled resolves after the failure, although the edit is kept", async () => {
      const { send, calls } = fakeServer();
      const saver = createAutosaver({ send, correction: opened(), delay: 10 });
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
      const saver = createAutosaver({ send, correction: opened(), delay: 10 });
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
      expect(calls[1].body).toEqual(sent("c0", 1, 2));
    });
  });

  it("does nothing more once disposed: no retry, no callback for a late answer", async () => {
    const { send, calls } = fakeServer();
    const onChange = vi.fn();
    const onRefused = vi.fn();
    const saver = createAutosaver({ send, correction: opened(), delay: 10, onChange, onRefused });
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
    expect(onRefused).not.toHaveBeenCalled();
    expect(saver.dirty()).toBe(false);
    expect(settled).toHaveBeenCalled();
  });

  it("flush sends a pending edit at once", async () => {
    const { send, calls } = fakeServer();
    const saver = createAutosaver({ send, correction: null, delay: 1500 });
    saver.edit(body(1));
    saver.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);
  });

  it("settled resolves once the last edit is stored", async () => {
    const { send, calls } = fakeServer();
    const saver = createAutosaver({ send, correction: null, delay: 10 });
    const done = vi.fn();
    saver.edit(body(1));
    saver.flush();
    void saver.settled().then(done);
    await vi.advanceTimersByTimeAsync(0);
    expect(done).not.toHaveBeenCalled();
    calls[0].resolve(saved("c1"));
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalled();
    const idle = vi.fn();
    void saver.settled().then(idle);
    await vi.advanceTimersByTimeAsync(0);
    expect(idle).toHaveBeenCalled();
  });

  it("is dirty while an edit is not yet stored", async () => {
    const { send, calls } = fakeServer();
    const saver = createAutosaver({ send, correction: null, delay: 10 });
    expect(saver.dirty()).toBe(false);
    saver.edit(body(1));
    expect(saver.dirty()).toBe(true);
    await vi.advanceTimersByTimeAsync(10);
    expect(saver.dirty()).toBe(true);
    calls[0].resolve(saved("c1"));
    await vi.advanceTimersByTimeAsync(0);
    expect(saver.dirty()).toBe(false);
  });

  it("saves a redone doc like any edit", async () => {
    const { send, calls } = fakeServer();
    const saver = createAutosaver({ send, correction: opened(), delay: 10 });
    const doc = fromTranscript({
      words: [{ text: "hello", start: 0, end: 1, speaker: "speaker_0", logprob: null }],
      turns: [],
    } as never);
    let s = record(startSession(doc), editWord(doc, "w0", "world"));
    s = undo(s);
    saver.edit(toSave(s.doc));
    await vi.advanceTimersByTimeAsync(10);
    calls[0].resolve(saved("c0"));
    await vi.advanceTimersByTimeAsync(0);
    s = redo(s);
    saver.edit(toSave(s.doc));
    await vi.advanceTimersByTimeAsync(10);
    expect(calls[1].body.words.map((w) => w.text)).toEqual(["world"]);
  });
});
