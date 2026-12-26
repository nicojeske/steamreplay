import { describe, expect, it } from "vitest";
import type { Doc, Word } from "../../lib/correctionModel";
import { nudge, type StretchRun } from "./nudge";

const w = (id: string, speaker: string, start: number, end: number): Word => ({ id, text: id, start, end, speaker, logprob: null, unsure: false });
// s0: a (1-2), b (3-4); s1: c (2-3)
const doc: Doc = { words: [w("a", "s0", 1, 2), w("c", "s1", 2, 3), w("b", "s0", 3, 4)], persons: {}, known: ["s0", "s1"], seq: 3 };
const span = (d: Doc, id: string) => {
  const x = d.words.find((u) => u.id === id) as Word;
  return [x.start, x.end];
};
const right = { dir: 1, big: false, endOnly: false } as const;

describe("nudge (Alt+←/→ in the clip editor)", () => {
  it("says what to do when nothing is selected", () => {
    expect(nudge(doc.words, [], right, 10)).toEqual({ flash: "Select words to nudge them" });
    expect(nudge(doc.words, [], { ...right, endOnly: true }, 10)).toEqual({ flash: "Select words to nudge their end" });
  });
  it("with Ctrl stretches several words of one Speaker around their start, 10 ms or 50 ms, and selects them at their new times", () => {
    const n = nudge(doc.words, ["b", "a"], { dir: 1, big: false, endOnly: true }, 10);
    if (!n || "flash" in n) throw new Error("expected a nudge");
    const next = n.op(doc);
    expect([span(next, "a"), span(next, "b"), span(next, "c")]).toEqual([
      [1, 2.003],
      [3.007, 4.01],
      [2, 3],
    ]);
    expect(n.mergeKey).toBe("nudge:a,b:end");
    expect(n.range).toEqual({ a: 1, b: 4.01, ids: ["a", "b"] });
    const big = nudge(doc.words, ["a", "b"], { dir: -1, big: true, endOnly: true }, 10);
    if (!big || "flash" in big) throw new Error("expected a nudge");
    expect(span(big.op(doc), "b")).toEqual([2.967, 3.95]);
  });
  it("with Ctrl says why several words can't be stretched", () => {
    const end = { ...right, endOnly: true };
    expect(nudge(doc.words, ["a", "c"], end, 10)).toEqual({ flash: "Select words of one Speaker to nudge their end" });
    const three = [...doc.words, w("d", "s0", 5, 6)];
    expect(nudge(three, ["a", "d"], end, 10)).toEqual({ flash: "Also select the words in between to nudge their end" });
  });
  it("keeps the proportions over a long run of stretches, and gets back to where it began", () => {
    // 20 ms, a pause of 20 ms, then a long word: one press alone moves the short times by less than 1 ms.
    let d: Doc = { ...doc, words: [w("a", "s0", 1, 1.02), w("b", "s0", 1.04, 3)] };
    const before = d;
    let run: StretchRun | undefined;
    const press = (dir: 1 | -1) => {
      const n = nudge(d.words, ["a", "b"], { dir, big: false, endOnly: true }, 10, run);
      if (!n || "flash" in n) throw new Error("expected a nudge");
      d = n.op(d);
      run = n.run;
    };
    for (let i = 0; i < 200; i++) press(1);
    expect([span(d, "a"), span(d, "b")]).toEqual([
      [1, 1.04],
      [1.08, 5],
    ]);
    for (let i = 0; i < 200; i++) press(-1);
    expect([span(d, "a"), span(d, "b")]).toEqual([span(before, "a"), span(before, "b")]);
  });
  it("pushes on a neighbour that a run of stretches reaches over a gap, and gets the selected words back", () => {
    let d: Doc = { ...doc, words: [w("a", "s0", 0.5, 0.8), w("b", "s0", 0.8, 1), w("c", "s0", 1.015, 1.4)] };
    const before = d;
    let run: StretchRun | undefined;
    const press = (dir: 1 | -1) => {
      const n = nudge(d.words, ["a", "b"], { dir, big: false, endOnly: true }, 10, run);
      if (!n || "flash" in n) throw new Error("expected a nudge");
      d = n.op(d);
      run = n.run;
    };
    for (let i = 0; i < 5; i++) press(1);
    // As one word would: to the neighbour, then it gives way.
    expect([span(d, "a"), span(d, "b"), span(d, "c")]).toEqual([
      [0.5, 0.83],
      [0.83, 1.05],
      [1.05, 1.4],
    ]);
    for (let i = 0; i < 5; i++) press(-1);
    expect([span(d, "a"), span(d, "b"), span(d, "c")]).toEqual([span(before, "a"), span(before, "b"), [1.05, 1.4]]);
  });
  it("starts a new run for another selection of the same words' times", () => {
    const three = { ...doc, words: [w("a", "s0", 1, 2), w("b", "s0", 2, 3), w("d", "s0", 3, 4)] };
    const end = { dir: 1, big: true, endOnly: true } as const;
    const first = nudge(three.words, ["a", "b", "d"], end, 10);
    if (!first || "flash" in first) throw new Error("expected a nudge");
    const next = first.op(three);
    const second = nudge(next.words, ["b", "d"], end, 10, first.run);
    if (!second || "flash" in second) throw new Error("expected a nudge");
    expect(span(second.op(next), "a")).toEqual(span(next, "a"));
  });
  it("moves one word 10 ms, 50 ms with Shift, keyed per word so a run merges, and selects its new span", () => {
    const n = nudge(doc.words, ["a"], right, 10);
    if (!n || "flash" in n) throw new Error("expected a nudge");
    expect(span(n.op(doc), "a")).toEqual([1.01, 2.01]);
    expect(n.mergeKey).toBe("nudge:a:move");
    expect(n.range).toEqual({ a: 1.01, b: 2.01, id: "a" });
    const big = nudge(doc.words, ["a"], { dir: -1, big: true, endOnly: false }, 10);
    if (!big || "flash" in big) throw new Error("expected a nudge");
    expect(span(big.op(doc), "a")).toEqual([0.95, 1.95]);
  });
  it("with Ctrl moves only the end of the one selected word", () => {
    const n = nudge(doc.words, ["a"], { dir: -1, big: false, endOnly: true }, 10);
    if (!n || "flash" in n) throw new Error("expected a nudge");
    expect(span(n.op(doc), "a")).toEqual([1, 1.99]);
    expect(n.mergeKey).toBe("nudge:a:end");
    expect(n.range).toEqual({ a: 1, b: 1.99, id: "a" });
  });
  it("moves several selected words together, keyed by the sorted ids, and selects exactly them at their new times", () => {
    const n = nudge(doc.words, ["b", "a"], { dir: 1, big: true, endOnly: false }, 10);
    if (!n || "flash" in n) throw new Error("expected a nudge");
    const next = n.op(doc);
    expect([span(next, "a"), span(next, "b")]).toEqual([
      [1.05, 2.05],
      [3.05, 4.05],
    ]);
    expect(span(next, "c")).toEqual([2, 3]);
    expect(n.mergeKey).toBe("nudge:a,b");
    expect(n.range).toEqual({ a: 1.05, b: 4.05, ids: ["a", "b"] });
  });
  it("is null when the word is already against its limit", () => {
    expect(nudge([w("z", "s0", 9, 10)], ["z"], { dir: 1, big: false, endOnly: false }, 10)).toBe(null);
    expect(nudge([w("z", "s0", 0, 1)], ["z"], { dir: -1, big: false, endOnly: false }, 10)).toBe(null);
    const last = [w("y", "s0", 8, 9), w("z", "s0", 9, 10)];
    expect(nudge(last, ["y", "z"], { dir: 1, big: false, endOnly: true }, 10)).toBe(null);
  });
});
