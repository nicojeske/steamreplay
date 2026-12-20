import { describe, expect, it } from "vitest";
import type { Doc, Word } from "../../lib/correctionModel";
import { nudge } from "./nudge";

const w = (id: string, speaker: string, start: number, end: number): Word => ({ id, text: id, start, end, speaker, logprob: null, unsure: false });
// s0: a (1-2), b (3-4); s1: c (2-3)
const doc: Doc = { words: [w("a", "s0", 1, 2), w("c", "s1", 2, 3), w("b", "s0", 3, 4)], persons: {}, known: ["s0", "s1"], seq: 3 };
const span = (d: Doc, id: string) => {
  const x = d.words.find((u) => u.id === id) as Word;
  return [x.start, x.end];
};
const right = { dir: 1, big: false, endOnly: false } as const;

describe("nudge (Alt+←/→ in the clip editor)", () => {
  it("says what to do when nothing, or not exactly one word for its end, is selected", () => {
    expect(nudge(doc.words, [], null, right, 10)).toEqual({ flash: "Select words to nudge them" });
    expect(nudge(doc.words, ["a", "b"], { a: 1, b: 4 }, { ...right, endOnly: true }, 10)).toEqual({ flash: "Select exactly one word to nudge its end" });
  });
  it("moves one word 10 ms, 50 ms with Shift, keyed per word so a run merges, and selects its new span", () => {
    const n = nudge(doc.words, ["a"], { a: 1, b: 2 }, right, 10);
    if (!n || "flash" in n) throw new Error("expected a nudge");
    expect(span(n.op(doc), "a")).toEqual([1.01, 2.01]);
    expect(n.mergeKey).toBe("nudge:a:move");
    expect(n.range).toEqual({ a: 1.01, b: 2.01 });
    const big = nudge(doc.words, ["a"], null, { dir: -1, big: true, endOnly: false }, 10);
    if (!big || "flash" in big) throw new Error("expected a nudge");
    expect(span(big.op(doc), "a")).toEqual([0.95, 1.95]);
  });
  it("with Ctrl moves only the end of the one selected word", () => {
    const n = nudge(doc.words, ["a"], { a: 1, b: 2 }, { dir: -1, big: false, endOnly: true }, 10);
    if (!n || "flash" in n) throw new Error("expected a nudge");
    expect(span(n.op(doc), "a")).toEqual([1, 1.99]);
    expect(n.mergeKey).toBe("nudge:a:end");
    expect(n.range).toEqual({ a: 1, b: 1.99 });
  });
  it("moves several selected words together, keyed by the sorted ids, and shifts the selection along", () => {
    const n = nudge(doc.words, ["b", "a"], { a: 0.9, b: 4.1 }, { dir: 1, big: true, endOnly: false }, 10);
    if (!n || "flash" in n) throw new Error("expected a nudge");
    const next = n.op(doc);
    expect([span(next, "a"), span(next, "b")]).toEqual([
      [1.05, 2.05],
      [3.05, 4.05],
    ]);
    expect(span(next, "c")).toEqual([2, 3]);
    expect(n.mergeKey).toBe("nudge:a,b");
    expect(n.range).toEqual({ a: 0.95, b: 4.15 });
  });
  it("is null when the word is already against its limit", () => {
    expect(nudge([w("z", "s0", 9, 10)], ["z"], null, { dir: 1, big: false, endOnly: false }, 10)).toBe(null);
    expect(nudge([w("z", "s0", 0, 1)], ["z"], null, { dir: -1, big: false, endOnly: false }, 10)).toBe(null);
  });
});
