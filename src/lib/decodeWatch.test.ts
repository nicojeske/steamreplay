import { describe, expect, it } from "vitest";
import { createDecodeWatch } from "./decodeWatch";

describe("createDecodeWatch", () => {
  it("finds nothing wrong with smooth playback", () => {
    const watch = createDecodeWatch();
    watch.start(0, 0);
    expect(watch.check(2, 120, 1)).toBeNull();
    expect(watch.check(10, 600, 1)).toBeNull();
  });

  it("reports a video that plays without a picture", () => {
    const watch = createDecodeWatch();
    watch.start(5, 40);
    expect(watch.check(6, 40, 1)).toBeNull();
    expect(watch.check(6.6, 40, 1)).toEqual({ kind: "decode", reason: "no video frames decoded" });
  });

  it("reports frames that decode too slowly", () => {
    const watch = createDecodeWatch();
    watch.start(0, 0);
    expect(watch.check(4, 40, 1)).toEqual({ kind: "slow", reason: "10 frames per second" });
  });

  // Sped up, a player drops frames that it would show at 1×.
  it("does not judge the speed above 1×, but still misses a picture there", () => {
    const watch = createDecodeWatch();
    watch.start(0, 0);
    expect(watch.check(4, 40, 2)).toBeNull();
    watch.start(0, 0);
    expect(watch.check(4, 0, 2)).toEqual({ kind: "decode", reason: "no video frames decoded" });
  });

  it("does not count the distance of a jump as playback", () => {
    const watch = createDecodeWatch();
    watch.start(0, 1);
    watch.pause();
    expect(watch.check(88, 151, 1)).toBeNull();
    watch.start(88, 151);
    expect(watch.check(92, 391, 1)).toBeNull();
  });

  // As traced in WebKitGTK: 151 frames before a jump to 88 s, 1 shortly after it.
  it("starts over when the player restarts its frame counter", () => {
    const watch = createDecodeWatch();
    watch.start(88, 151);
    expect(watch.check(88.1, 1, 1)).toBeNull();
    expect(watch.check(92, 235, 1)).toBeNull();
    expect(watch.check(94, 235, 1)).toBeNull();
  });

  it("still reports a slow video after the counter restarted", () => {
    const watch = createDecodeWatch();
    watch.start(88, 151);
    watch.check(88, 1, 1);
    expect(watch.check(92, 41, 1)).toEqual({ kind: "slow", reason: "10 frames per second" });
  });
});
