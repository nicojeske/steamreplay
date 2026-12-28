import { describe, expect, it, vi } from "vitest";
import type { SessionSummary, StatusCounts } from "../bindings";
import { formatRelativeDate } from "./format";
import { isShortAndIdle, matchesSearch, pendingKeptText, recordingName } from "./library";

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

describe("recordingName", () => {
  const goblin = session({ id: "111/bg/bg_900001_20261222_201530", appId: "900001", gameName: "Goblin Tunnels", startedAt: "2026-12-22T20:19:00" });

  it("is the game and when the recording began", () => {
    expect(recordingName(goblin.id, [goblin])).toBe(`Goblin Tunnels, ${formatRelativeDate("2026-12-22T20:19:00")}`);
  });

  it("goes by the id once Steam has deleted the recording, with the game if another one of it is there", () => {
    expect(recordingName("111/bg/bg_900001_20260903_210012", [goblin])).toBe(`Goblin Tunnels, ${formatRelativeDate("2026-09-03T21:00:12Z")}`);
    expect(recordingName("111/bg/bg_730_20260903_210012", [goblin])).toBe(formatRelativeDate("2026-09-03T21:00:12Z"));
  });

  it("is unknown for an id that says nothing", () => {
    expect(recordingName("rec", [goblin])).toBeNull();
  });
});

describe("matchesSearch", () => {
  const now = new Date("2026-12-22T12:00:00");
  const goblin = session({ appId: "900001", gameName: "Goblin Tunnels", startedAt: "2026-12-21T19:05:00" });
  const other = session({ appId: "730", gameName: "Überlebt 2", startedAt: "2026-12-03T08:21:00" });
  const found = (query: string, s = goblin) => matchesSearch(s, query, now);

  it("finds a recording by its day, however it is written", () => {
    for (const q of ["dec 21", "21 december", "2026-12-21", "December 21", "yesterday", "DEC 21"]) {
      expect(found(q), q).toBe(true);
      expect(found(q, other), q).toBe(false);
    }
    expect(matchesSearch(goblin, "today", new Date("2026-12-21T23:00:00"))).toBe(true);
  });

  it("finds it by the date as the card shows it", () => {
    for (const day of [new Date("2026-12-21T23:00:00"), now, new Date("2027-03-01T12:00:00")]) {
      const card = formatRelativeDate(goblin.startedAt, day);
      const date = card.slice(0, card.lastIndexOf(card.includes(", ") ? ", " : " "));
      expect(matchesSearch(goblin, date, day), date).toBe(true);
    }
  });

  it("wants every word, in the name or the date", () => {
    expect(found("goblin dec 21")).toBe(true);
    expect(found("tunnels")).toBe(true);
    expect(found("goblin dec 20")).toBe(false);
    expect(found("goblin dec 21", session({ ...other, startedAt: goblin.startedAt }))).toBe(false);
  });

  it("ignores case and accents on both sides", () => {
    expect(found("uberlebt", other)).toBe(true);
    expect(found("Überlebt", session({ ...other, gameName: "Uberlebt" }))).toBe(true);
  });

  it("matches a number only from the start of a number in the date", () => {
    expect(found("26 dec")).toBe(false);
    expect(found("dec 2")).toBe(true);
    expect(found("dec 2", session({ ...other, gameName: "Cave" }))).toBe(false);
    expect(found("dec 20")).toBe(false); // not the year 2026
    expect(found("202")).toBe(true);
    expect(found("026-12-21")).toBe(false);
  });

  it("does not look for a number in the month's number once the month is named", () => {
    const on = (day: string) => session({ ...other, gameName: "Cave", startedAt: `2026-12-${day}T08:21:00` });
    for (const q of ["dec 12", "12 dec", "december 12", "December 12,"]) {
      expect(found(q, on("12")), q).toBe(true);
      expect(found(q, on("21")), q).toBe(false);
    }
    for (const day of ["01", "10", "19"]) expect(found("dec 1", on(day)), day).toBe(true);
    for (const day of ["02", "21"]) expect(found("december 1", on(day)), day).toBe(false);
    expect(found("dec 03", on("03"))).toBe(true);
    // Without a month in words, the date as 2026-12-21 is searched as before.
    for (const q of ["2026-12-21", "2026 12 21", "12", "2026 12"]) expect(found(q), q).toBe(true);
    expect(found("dec 2026-12-21")).toBe(true);
  });

  it("matches times only with a colon", () => {
    expect(found("dec 21", other)).toBe(false);
    expect(found("8:21", other)).toBe(true);
    expect(found("08:21", other)).toBe(true);
    expect(found("8:2", other)).toBe(true);
    expect(found("8:21")).toBe(false);
    expect(found("19:05")).toBe(true);
    expect(found("9:05")).toBe(false);
  });

  it("finds a time with the am or pm that a card has", () => {
    const at = (time: string, query: string) => {
      const clock = vi.spyOn(Date.prototype, "toLocaleTimeString").mockReturnValue(time);
      try {
        return found(query);
      } finally {
        clock.mockRestore();
      }
    };
    // Some systems put a narrow space before it.
    for (const card of ["07:05 PM", "07:05\u202fPM"])
      for (const q of ["7:05 pm", "07:05 PM", "7:05pm", "goblin dec 21, 07:05 PM", "7:05 pm yesterday"]) expect(at(card, q), q).toBe(true);
    expect(at("07:05 PM", "7:05 am")).toBe(false);
    expect(at("07:05 PM", "dec 21 pm")).toBe(false); // no time without a colon
    expect(at("19:05", "19:05")).toBe(true);
  });

  it("finds a game by its whole app id", () => {
    expect(found("900001")).toBe(true);
    expect(found(" 730 ", other)).toBe(true);
    expect(found("90000")).toBe(false);
  });

  it("finds everything with an empty search", () => {
    expect(found("  ")).toBe(true);
  });
});
