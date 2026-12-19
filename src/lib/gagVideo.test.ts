import { describe, expect, it } from "vitest";
import type { Gag } from "../bindings";
import { gagVideoView } from "./gagVideo";

const gag = (over: Partial<Gag> = {}): Gag => ({
  id: "g1",
  title: "Claw",
  reason: "Kehrt wieder",
  members: ["h1", "h2", "h3"],
  model: "m",
  createdAt: "2026-12-12T00:00:00Z",
  ...over,
});
const URL = "https://clips.example.com/w/abc";

describe("the gag video on a running gag's header", () => {
  it("can be made from 2 kept members, and says why not before", () => {
    expect(gagVideoView(gag(), 2, false, true).canMake).toBe(true);
    const few = gagVideoView(gag(), 1, false, true);
    expect(few.canMake).toBe(false);
    expect(few.makeTitle).toMatch(/at least 2 kept/);
  });

  it("is not offered for upload before it is made", () => {
    expect(gagVideoView(gag(), 3, false, true)).toMatchObject({ note: null, upload: null });
  });

  it("offers Upload once it exists and Fireshare is connected", () => {
    const made = gag({ video: "/data/clips/rec.g1.mp4" });
    expect(gagVideoView(made, 3, false, true)).toMatchObject({ note: "made", upload: { kind: "upload" } });
    expect(gagVideoView(made, 3, false, false).upload).toBeNull();
  });

  it("offers Open once it is on Fireshare", () => {
    const uploaded = gag({ video: "/data/clips/rec.g1.mp4", fireshareUrl: URL });
    expect(gagVideoView(uploaded, 3, false, true).upload).toEqual({ kind: "open", url: URL });
  });

  it("says so when members or their clips changed since it was made, and Make video stays on", () => {
    const view = gagVideoView(gag({ video: "/data/clips/rec.g1.mp4" }), 3, true, true);
    expect(view).toMatchObject({ note: "stale", canMake: true });
  });

  it("is not offered for upload while it is out of date", () => {
    expect(gagVideoView(gag({ video: "/data/clips/rec.g1.mp4" }), 3, true, true).upload).toBeNull();
  });
});
