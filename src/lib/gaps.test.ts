import { expect, it } from "vitest";
import { knownGaps } from "./gaps";

it("has one gap for each run of missing chunks, in seconds from the first chunk", () => {
  expect(knownGaps({ first: 21, last: 100, count: 76, missing: [40, 41, 42, 60] }, 3)).toEqual([
    { startS: 57, endS: 66 },
    { startS: 117, endS: 120 },
  ]);
});

it("has none in a whole or an empty recording", () => {
  expect(knownGaps({ first: 1, last: 20, count: 20, missing: [] }, 3)).toEqual([]);
  expect(knownGaps({ first: 0, last: 0, count: 0, missing: [] }, 3)).toEqual([]);
});
