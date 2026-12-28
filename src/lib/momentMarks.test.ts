import { expect, test } from "vitest";
import { coloured, laneTints, momentTints, numbers, movedMoments } from "./momentMarks";

/** `n` moments of 4 s, one each minute; the best is the first. */
const everyMinute = (n: number) => Array.from({ length: n }, (_, i) => ({ startS: i * 60, endS: i * 60 + 4 }));
const upTo = (n: number) => Array.from({ length: n }, (_, i) => i);

test("once laughs are found, every moment is coloured", () => {
  expect(coloured(30, { finding: false, spanS: 3600, selected: null })).toEqual(upTo(30));
});

test("while they are being found, only the best 20 are, until 10 minutes or less are in sight", () => {
  expect(coloured(30, { finding: true, spanS: 3600, selected: null })).toEqual(upTo(20));
  expect(coloured(30, { finding: true, spanS: 601, selected: null })).toEqual(upTo(20));
  expect(coloured(30, { finding: true, spanS: 600, selected: null })).toEqual(upTo(30));
});

test("the selected moment is coloured even if it isn't one of the best 20", () => {
  expect(coloured(30, { finding: true, spanS: 3600, selected: 26 })).toEqual([...upTo(20), 26]);
  expect(coloured(30, { finding: true, spanS: 3600, selected: 3 })).toEqual(upTo(20));
  // Left over from a longer list.
  expect(coloured(5, { finding: true, spanS: 3600, selected: 26 })).toEqual(upTo(5));
});

const labels = (found: ReturnType<typeof numbers>) => found.map((n) => n.label);

test("each moment has its rank as number where there is room", () => {
  const found = numbers(everyMinute(3), upTo(3), { view: { start: 0, end: 180 }, width: 900, clipped: [], selected: null });
  expect(found).toEqual([
    { index: 0, x: 0, label: "1" },
    { index: 1, x: 300, label: "2" },
    { index: 2, x: 600, label: "3" },
  ]);
});

test("where two would overlap, the better one keeps its number", () => {
  const moments = [{ startS: 52, endS: 55 }, { startS: 50, endS: 51 }, { startS: 80, endS: 82 }];
  const found = numbers(moments, upTo(3), { view: { start: 0, end: 100 }, width: 500, clipped: [], selected: null });
  expect(labels(found)).toEqual(["1", "3"]);
});

test("the selected one comes first", () => {
  const moments = [{ startS: 52, endS: 55 }, { startS: 50, endS: 51 }];
  const found = numbers(moments, upTo(2), { view: { start: 0, end: 100 }, width: 500, clipped: [], selected: 1 });
  expect(labels(found)).toEqual(["2"]);
});

test("a moment that isn't coloured has no number", () => {
  const found = numbers(everyMinute(3), [0, 2], { view: { start: 0, end: 180 }, width: 900, clipped: [], selected: null });
  expect(labels(found)).toEqual(["1", "3"]);
});

test("a clipped one has a check at its number, or the check alone where only that fits", () => {
  const view = { start: 0, end: 100 };
  const clipped = [null, null, ["Boss dies"]];
  const apart = [{ startS: 0, endS: 2 }, { startS: 40, endS: 42 }, { startS: 20, endS: 22 }];
  expect(labels(numbers(apart, upTo(3), { view, width: 500, clipped, selected: null }))).toEqual(["1", "✓ 3", "2"]);
  const close = [{ startS: 0, endS: 2 }, { startS: 25, endS: 27 }, { startS: 20.5, endS: 22.5 }];
  expect(labels(numbers(close, upTo(3), { view, width: 500, clipped, selected: null }))).toEqual(["1", "✓", "2"]);
});

test("panning doesn't change which moments have a number", () => {
  const moments = [{ startS: 50, endS: 51 }, { startS: 48, endS: 49 }, { startS: 46, endS: 47 }];
  const at = (start: number) => labels(numbers(moments, upTo(3), { view: { start, end: start + 100 }, width: 500, clipped: [], selected: null }));
  expect(at(0)).toEqual(["3", "1"]);
  // The best one is out of sight at the right.
  expect(at(-50.5)).toEqual(["3"]);
});

test("the number of a moment that starts before the view stays in sight as long as the moment does", () => {
  const moments = [{ startS: 0, endS: 40 }];
  const at = (start: number) => numbers(moments, [0], { view: { start, end: start + 100 }, width: 1000, clipped: [], selected: null })[0]?.x;
  expect(at(20)).toBe(0);
  expect(at(39.5)).toBeLessThan(0);
  expect(at(50)).toBeUndefined();
});

/** Three moments: a plain one, a clipped one and the selected one. */
const three = momentTints(everyMinute(3), [0, 1, 2], { clipped: [null, ["a clip"], null], selected: 2 });

test("the strongest pink lies on top: clipped moments are paler, the selected one is full", () => {
  expect(three).toEqual([
    { startS: 60, endS: 64, outer: 0.25, inner: 0.45 },
    { startS: 0, endS: 4, outer: 0.55, inner: 1 },
    { startS: 120, endS: 124, outer: 1, inner: 1 },
  ]);
});

test("with laughs, Mic and Voice are pink where the Moments row is, Game and Other aren't", () => {
  expect(laneTints("mic", true, three)).toBe(three);
  expect(laneTints("voice", true, three)).toBe(three);
  expect(laneTints("game", true, three)).toEqual([]);
  expect(laneTints("other", true, three)).toEqual([]);
});

test("with loud moments no lane is pink", () => {
  for (const track of ["game", "mic", "voice", "other"] as const) expect(laneTints(track, false, three)).toEqual([]);
});

const found = (startS: number) => ({ startS, endS: startS + 4, peakS: startS + 1, score: 7 });

test("moments are earlier by what was trimmed since they were found, and those that went with it are dropped", () => {
  expect(movedMoments([found(20), found(2), found(4)], 6)).toEqual([found(14), found(-2)]);
});

test("moments stay where nothing was trimmed", () => {
  const moments = [found(20)];
  expect(movedMoments(moments, 0)).toBe(moments);
});
