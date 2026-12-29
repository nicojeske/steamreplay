import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CorrectionSave, SavedCorrection } from "../bindings";
import { createAutosaver } from "./correctionAutosave";
import { createSavers, discard, isDirty, storeForReview, type Savers } from "./clipSavers";
import { IpcError } from "./ipc";
import { createNameSaver } from "./speakerNames";

/** Savers whose Correction save stays on its way until `answer` is called. */
function savers() {
  let answer: (ok: boolean) => void = () => {};
  const correction = createAutosaver({
    send: () =>
      new Promise((resolve, reject) => {
        answer = (ok) => (ok ? resolve({ correction: { id: "c1", revision: 1 }, keptPersons: {} } as never) : reject(new Error("offline")));
      }),
    correction: null,
    delay: 60_000,
    onChange: () => {},
    onRefused: () => {},
  });
  const names = createNameSaver({ send: () => Promise.resolve(), onChange: () => {} });
  const s: Savers = { correction, names, discarded: false };
  correction.edit({ words: [] } as never);
  return { s, answer: (ok: boolean) => answer(ok) };
}

describe("storing the edits before a review action", () => {
  it("goes on once they are stored", async () => {
    const { s, answer } = savers();
    const outcome = storeForReview(s, () => s, true);
    answer(true);
    expect(await outcome).toBe("go");
  });

  it("refuses when the save failed", async () => {
    const { s, answer } = savers();
    const outcome = storeForReview(s, () => s, true);
    answer(false);
    expect(await outcome).toBe("unsaved");
  });

  it.each([true, false])("stops when the edits were discarded meanwhile (the save then worked: %s)", async (ok) => {
    const { s, answer } = savers();
    const outcome = storeForReview(s, () => s, true);
    discard(s);
    answer(ok);
    expect(await outcome).toBe("gone");
  });

  it("stops when the savers are not the open clip's any more", async () => {
    const { s, answer } = savers();
    let open: Savers | null = s;
    const outcome = storeForReview(s, () => open, true);
    open = null;
    answer(true);
    expect(await outcome).toBe("gone");
  });

  it.each([true, false])("stops when the clip was changed by somebody else, also for an action that needs no stored edit (%s)", async (requireStored) => {
    const s = createSavers({
      transcript: { correction: { id: "c0", revision: 1 }, fromTracks: false, transcription: null },
      persons: {},
      delay: 60_000,
      sendName: () => Promise.resolve(),
      sendCorrection: () => Promise.reject(new IpcError({ kind: "correctionOutdated", message: "Changed." })),
    });
    s.correction.edit({ words: [], persons: {} });
    expect(await storeForReview(s, () => s, requireStored)).toBe("refused");
  });
});

/**
 * A Fireshare that keeps revisions, as `corrections/routes.py` and `speakers/routes.py` of v1.19.0
 * answer: a save made on anything but the current Correction is refused, and a name written into one
 * raises its revision.
 */
function fireshare() {
  let correction: { id: string; revision: number } | null = null;
  let started = 0;
  const later = <T>(answer: () => T) => new Promise<T>((resolve, reject) => setTimeout(() => {
    try {
      resolve(answer());
    } catch (e) {
      reject(e);
    }
  }, 100));
  return {
    revision: () => correction?.revision ?? null,
    sendName: () =>
      later(() => {
        if (correction) correction = { ...correction, revision: correction.revision + 1 };
      }),
    sendCorrection: (save: CorrectionSave) =>
      later((): SavedCorrection => {
        if (save.extends !== (correction?.id ?? null) || save.revision !== (correction?.revision ?? null))
          throw new IpcError({ kind: "correctionOutdated", message: "Changed." });
        correction = correction ? { ...correction, revision: correction.revision + 1 } : { id: `c${++started}`, revision: 1 };
        return { correction: { ...correction, createdAt: null, savedBy: null, savedAt: null }, keptPersons: {} };
      }),
  };
}

describe("one person's saves", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const words = (text: string) => ({ words: [{ text, start: 0, end: 1, speaker: "speaker_0", logprob: null }], persons: { speaker_0: 2 } });

  it("are never refused, with names and words stored right after each other", async () => {
    const server = fireshare();
    const onRefused = vi.fn();
    const s = createSavers({ transcript: null, persons: {}, delay: 10, sendName: server.sendName, sendCorrection: server.sendCorrection, onRefused });
    s.names.edit({ speaker_0: 2 });
    // While the name is on its way, the first word starts the Correction; it waits for the name.
    s.correction.edit(words("one"));
    await vi.advanceTimersByTimeAsync(20);
    expect(server.revision()).toBeNull();
    await vi.advanceTimersByTimeAsync(100);
    s.correction.edit(words("two"));
    await vi.advanceTimersByTimeAsync(20);
    s.correction.edit(words("one"));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onRefused).not.toHaveBeenCalled();
    expect(server.revision()).toBe(2);
    expect(isDirty(s)).toBe(false);
  });
});
