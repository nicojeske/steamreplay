import { describe, expect, it } from "vitest";
import { createRoutes } from "./clipRoute";

const OWN = "/clips/a.mp4";
const [ODD, FINE] = ["/cache/downloads/aa.mp4", "/cache/downloads/bb.mp4"];
const file = { proxy: false, blob: false, warn: false };

describe("how a clip's file reaches the player", () => {
  it("starts with the file itself, fetched into a blob where the webview needs that", () => {
    expect(createRoutes(false).first(OWN, false, "auto", null)).toEqual(file);
    expect(createRoutes(true).first(ODD, true, "auto", null)).toEqual({ ...file, blob: true });
  });

  it("learns for all of this PC's clips what one of them needed, and leaves downloaded ones alone", () => {
    const routes = createRoutes(false);
    routes.learn(OWN, false, { blob: true });
    routes.learn(OWN, false, { proxy: true });
    expect(routes.first("/clips/b.mp4", false, "auto", null)).toEqual({ ...file, proxy: true, blob: true });
    expect(routes.first(ODD, true, "auto", null)).toEqual(file);
  });

  it("learns for one downloaded file only what that one needed", () => {
    const routes = createRoutes(false);
    routes.learn(ODD, true, { blob: true });
    routes.learn(ODD, true, { proxy: true });
    expect(routes.first(ODD, true, "auto", null)).toEqual({ ...file, proxy: true, blob: true });
    expect(routes.first(FINE, true, "auto", null)).toEqual(file);
    expect(routes.first(OWN, false, "auto", null)).toEqual(file);
  });

  it.each(["format", "size"] as const)("takes the copy for a video that needs it for its %s", (need) => {
    expect(createRoutes(false).first(ODD, true, "auto", need)).toEqual({ ...file, proxy: true });
  });

  it("keeps the original if the setting says so, and warns where it shows wrongly", () => {
    const routes = createRoutes(false);
    routes.learn(ODD, true, { proxy: true });
    expect(routes.first(ODD, true, "original", "format")).toEqual({ ...file, warn: true });
    expect(routes.first(ODD, true, "original", "size")).toEqual(file);
  });

  it("always takes the copy if the setting says so", () => {
    expect(createRoutes(false).first(OWN, false, "transcode", null)).toEqual({ ...file, proxy: true });
  });
});
