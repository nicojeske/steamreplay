import { describe, expect, it } from "vitest";
import type { SessionSummary, StatusCounts } from "../bindings";
import { isShortAndIdle, pendingKeptText } from "./library";

const session = (over: Partial<SessionSummary>) => ({ id: "a", kind: "background", durationS: 30, ...over }) as SessionSummary;
const counts = (over: Partial<StatusCounts>): StatusCounts => ({ suggested: 0, kept: 0, ignored: 0, ...over });

describe("isShortAndIdle", () => {
  it("is a background recording under 1 minute", () => {
    expect(isShortAndIdle(session({ durationS: 59.9 }), null, undefined)).toBe(true);
    expect(isShortAndIdle(session({ durationS: 0 }), null, undefined)).toBe(true);
  });

  it("is not one of exactly 1 minute", () => {
    expect(isShortAndIdle(session({ durationS: 60 }), null, undefined)).toBe(false);
  });

  it("is never a saved clip", () => {
    expect(isShortAndIdle(session({ kind: "clip" }), null, undefined)).toBe(false);
  });

  it("is never the open recording", () => {
    expect(isShortAndIdle(session({}), "a", undefined)).toBe(false);
    expect(isShortAndIdle(session({}), "b", undefined)).toBe(true);
  });

  it("is never a recording with suggestions, whatever became of them", () => {
    for (const status of ["suggested", "kept", "ignored"] as const)
      expect(isShortAndIdle(session({}), null, counts({ [status]: 1 }))).toBe(false);
    expect(isShortAndIdle(session({}), null, counts({}))).toBe(true);
  });
});

describe("pendingKeptText", () => {
  it("names pending and kept, leaving out a zero", () => {
    expect(pendingKeptText(counts({ suggested: 8, kept: 5 }))).toBe("8 pending · 5 kept");
    expect(pendingKeptText(counts({ suggested: 8 }))).toBe("8 pending");
    expect(pendingKeptText(counts({ kept: 5, ignored: 2 }))).toBe("5 kept");
  });

  it("is nothing without pending or kept ones", () => {
    expect(pendingKeptText(counts({ ignored: 2 }))).toBeNull();
    expect(pendingKeptText(undefined)).toBeNull();
  });
});
