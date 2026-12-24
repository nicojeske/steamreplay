import { describe, expect, it } from "vitest";
import { formatDuration, formatPercent, formatTimecode } from "./format";

describe("formatDuration", () => {
  it("writes minutes and seconds under an hour", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(42.9)).toBe("0:42");
    expect(formatDuration(12 * 60 + 12)).toBe("12:12");
    expect(formatDuration(3599)).toBe("59:59");
  });

  it("adds the hours, without a leading zero, from an hour on", () => {
    expect(formatDuration(3600)).toBe("1:00:00");
    expect(formatDuration(3 * 3600)).toBe("3:00:00");
    expect(formatDuration(12 * 3600 + 65)).toBe("12:01:05");
  });
});

describe("formatTimecode", () => {
  it("keeps the decimals in the same format", () => {
    expect(formatTimecode(5.25, 1)).toBe("0:05.3");
    expect(formatTimecode(62.5, 2)).toBe("1:02.50");
    expect(formatTimecode(3600.5, 1)).toBe("1:00:00.5");
    expect(formatTimecode(59.999, 2)).toBe("1:00.00");
  });
});

describe("formatPercent", () => {
  it("is a whole number with the sign right after it, rounded to the nearest", () => {
    expect([0, 0.404, 0.566, 0.57, 1].map(formatPercent)).toEqual(["0%", "40%", "57%", "57%", "100%"]);
  });
});
