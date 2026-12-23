import { describe, expect, it } from "vitest";
import { createAutosaver } from "./correctionAutosave";
import { discard, storeForReview, type Savers } from "./clipSavers";
import { createNameSaver } from "./speakerNames";

/** Savers whose Correction save stays on its way until `answer` is called. */
function savers() {
  let answer: (ok: boolean) => void = () => {};
  const correction = createAutosaver({
    send: () =>
      new Promise((resolve, reject) => {
        answer = (ok) => (ok ? resolve({ id: 1 } as never) : reject(new Error("offline")));
      }),
    correctionId: null,
    delay: 60_000,
    onChange: () => {},
    onReset: () => {},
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
});
