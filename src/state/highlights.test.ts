import { describe, expect, it } from "vitest";
import type { Game, HighlightRecord } from "../bindings";
import { fireshareRowState, needsGame } from "./highlights";

const record = (over: Partial<HighlightRecord>): HighlightRecord => ({
  id: "h1",
  recording: "rec",
  startS: 10,
  endS: 20,
  kind: "funny",
  title: "Titel",
  reason: "why",
  rank: 3,
  status: "suggested",
  model: "m",
  createdAt: "2026-12-12T00:00:00Z",
  ...over,
});

describe("fireshareRowState", () => {
  const url = "https://fireshare.example/w/abc";

  it("shows nothing while Fireshare isn't connected", () => {
    expect(fireshareRowState(record({ status: "kept", fireshareUrl: url }), false)).toBeNull();
    expect(fireshareRowState(record({ status: "kept" }), false)).toBeNull();
  });

  it("opens a kept highlight that has a link", () => {
    expect(fireshareRowState(record({ status: "kept", fireshareUrl: url }), true)).toEqual({
      kind: "open",
      url,
    });
  });

  it("marks a kept highlight without a link as not on Fireshare", () => {
    expect(fireshareRowState(record({ status: "kept" }), true)).toEqual({ kind: "notOnFireshare" });
  });

  it("marks a pending or ignored record with a link as still on Fireshare", () => {
    for (const status of ["suggested", "ignored"] as const)
      expect(fireshareRowState(record({ status, fireshareUrl: url }), true)).toEqual({
        kind: "stillOnFireshare",
        url,
      });
  });

  it("shows nothing for a pending record that was never uploaded", () => {
    expect(fireshareRowState(record({ status: "suggested" }), true)).toBeNull();
  });
});

describe("needsGame", () => {
  const games = [{ id: 7, name: "Deep Rock" }] as unknown as Game[];

  it("asks when nothing is remembered", () => {
    expect(needsGame(null, games)).toBe(true);
  });

  it("asks when the remembered game is gone from the server", () => {
    expect(needsGame(99, games)).toBe(true);
  });

  it("doesn't ask when the remembered game is on the server", () => {
    expect(needsGame(7, games)).toBe(false);
  });

  it("doesn't ask again after 'no game' was picked", () => {
    expect(needsGame(0, games)).toBe(false);
  });

  it("doesn't ask when the server has no games", () => {
    expect(needsGame(null, [])).toBe(false);
  });
});
