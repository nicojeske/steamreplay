import { describe, expect, it } from "vitest";
import { piecesOf } from "./segmentPieces";

/** `size` bytes that count up from 0. */
const bytes = (size: number) => Uint8Array.from({ length: size }, (_, i) => i).buffer;
const contents = (pieces: Uint8Array[]) => pieces.map((p) => [...p]);

describe("piecesOf", () => {
  it("leaves a segment smaller than the limit whole", () => {
    expect(contents(piecesOf(bytes(3), 4))).toEqual([[0, 1, 2]]);
  });

  it("leaves a segment exactly at the limit whole", () => {
    expect(contents(piecesOf(bytes(4), 4))).toEqual([[0, 1, 2, 3]]);
  });

  it("cuts a larger segment into pieces that keep every byte in order", () => {
    expect(contents(piecesOf(bytes(10), 4))).toEqual([[0, 1, 2, 3], [4, 5, 6, 7], [8, 9]]);
  });

  it("leaves no empty piece at the end of a multiple of the limit", () => {
    expect(contents(piecesOf(bytes(8), 4))).toEqual([[0, 1, 2, 3], [4, 5, 6, 7]]);
  });

  it("gives no pieces for an empty segment", () => {
    expect(piecesOf(bytes(0), 4)).toEqual([]);
  });
});
