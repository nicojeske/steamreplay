import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionDetail, TrackVolumes } from "../bindings";
import { FULL_VOLUMES } from "../lib/tracks";

const mocks = vi.hoisted(() => ({ getTrackVolumes: vi.fn(), setTrackVolumes: vi.fn() }));
vi.mock("../bindings", () => ({ commands: mocks }));

const { openTracks, readDefaults, saveAsDefault, setTrackVolume, tracksFor, useTrackVolumes } = await import("./trackVolumes");
const { useToasts } = await import("./toasts");

const volumes = () => useTrackVolumes.getState().volumes;
/** Opens a recording as `readRecording` does. */
const open = async (id: string, separateTracks = true) => openTracks(id, await readDefaults({ separateTracks } as SessionDetail));

let stored: TrackVolumes;
beforeEach(() => {
  stored = FULL_VOLUMES;
  mocks.getTrackVolumes.mockReset().mockImplementation(() => Promise.resolve({ status: "ok", data: stored }));
  mocks.setTrackVolumes.mockReset().mockImplementation((v: TrackVolumes) => {
    stored = v;
    return Promise.resolve({ status: "ok", data: null });
  });
});

describe("the Track volumes of the open recording", () => {
  it("are forgotten when another one opens", async () => {
    await open("a");
    setTrackVolume("game", 0);
    expect(tracksFor("a")).toEqual({ ...FULL_VOLUMES, game: 0 });
    await open("b");
    expect(volumes()).toEqual(FULL_VOLUMES);
    await open("a");
    expect(volumes()).toEqual(FULL_VOLUMES);
  });

  it("are what the next one opens with once saved as default", async () => {
    await open("a");
    setTrackVolume("game", 30);
    await saveAsDefault();
    setTrackVolume("mic", 0);
    await open("b");
    expect(volumes()).toEqual({ ...FULL_VOLUMES, game: 30 });
    expect(tracksFor("b")).toEqual({ ...FULL_VOLUMES, game: 30 });
  });

  it("stay unsaved, and say so, when the settings can't be written", async () => {
    await open("a");
    setTrackVolume("game", 30);
    mocks.setTrackVolumes.mockResolvedValue({ status: "error", error: { kind: "store", message: "disk full" } });
    await saveAsDefault();
    expect(useTrackVolumes.getState().defaults).toEqual(FULL_VOLUMES);
    expect(useToasts.getState().toasts.map((t) => t.text).join()).toContain("disk full");
  });

  it("are full when the defaults can't be read", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mocks.getTrackVolumes.mockResolvedValue({ status: "error", error: { kind: "store", message: "broken" } });
    await open("a");
    expect(volumes()).toEqual(FULL_VOLUMES);
  });
});

describe("what a clip gets", () => {
  it("is the Mix with every Track at full volume", async () => {
    await open("a");
    expect(tracksFor("a")).toBeNull();
  });

  it("is the Mix for a recording without separate Tracks, whatever the defaults", async () => {
    stored = { ...FULL_VOLUMES, game: 0 };
    await open("steam", false);
    expect(mocks.getTrackVolumes).not.toHaveBeenCalled();
    expect(useTrackVolumes.getState().recording).toBeNull();
    expect(tracksFor("steam")).toBeNull();
  });
});
