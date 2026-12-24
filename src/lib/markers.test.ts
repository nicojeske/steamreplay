import { describe, expect, it } from "vitest";
import { markerName } from "./markers";

const marker = (kind: string, title = "", raw: unknown = {}) => ({ kind, title, raw });

describe("markerName", () => {
  it("is the marker's own title", () => {
    expect(markerName(marker("usermarker", "Boss"))).toBe("Boss");
  });

  it("names a marker without a title by its kind", () => {
    expect(markerName(marker("usermarker"))).toBe("Marker");
    expect(markerName(marker("achievement"))).toBe("Achievement");
    expect(markerName(marker("error"))).toBe("Recording error");
  });

  it("doesn't count a Steam text key as a title", () => {
    expect(markerName(marker("error", "#GameRecording_RecordingFailed"))).toBe("Recording error");
  });

  it("calls a marker of an unknown kind Marker", () => {
    expect(markerName(marker("unknown"))).toBe("Marker");
    expect(markerName(marker("screenshot", "Nice view"))).toBe("Nice view");
  });

  it("doesn't count an achievement's internal name as a title", () => {
    expect(markerName(marker("achievement", "Holster", { achievement_name: "Holster" }))).toBe("Achievement");
    expect(markerName(marker("achievement", "Quick draw", { title: "Quick draw", achievement_name: "Holster" }))).toBe("Quick draw");
  });
});
