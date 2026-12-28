import { beforeEach, expect, test, vi } from "vitest";

/** What the webview keeps, by key. */
let stored: Map<string, string>;

beforeEach(() => {
  vi.resetModules();
  stored = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  });
});

/** Starts the app: reads what is stored. */
const start = async () => {
  vi.resetModules();
  return (await import("./ui")).useUi;
};

/** What v0.11 keeps, with every value other than its default. */
const V011 = {
  theme: "light",
  libraryWidth: 410,
  libraryCollapsed: true,
  inspectorWidth: 500,
  timelineHeight: 222,
  clipLaneHeight: 333,
  inspectorTab: "info",
  lastSessionId: "custom/bg/bg_1",
  collapsedGames: ["730"],
  kindFilter: "clip",
  hideShort: false,
  detectionOpen: true,
  loudnessLane: true,
  momentsFilter: "markers",
  momentsSort: "time",
  highlightsSort: "rank",
  highlightsShowIgnored: true,
  volume: 0.25,
  muted: true,
};

test("without anything stored, the panels have their default sizes and all show", async () => {
  expect((await start()).getState()).toMatchObject({
    leftWidth: 264,
    rightWidth: 344,
    exportHeight: 296,
    timelineHeight: 315,
    jobsHeight: 190,
    libraryOpen: true,
    jobsOpen: true,
    rightOpen: true,
    exportFolded: false,
  });
});

test("the old version's choices are taken over, its sizes, collapsed library and tab are not", async () => {
  stored.set("ui", JSON.stringify(V011));
  const state = (await start()).getState();
  expect(state).toMatchObject({
    theme: "light",
    lastSessionId: "custom/bg/bg_1",
    collapsedGames: ["730"],
    kindFilter: "clip",
    hideShort: false,
    detectionOpen: true,
    loudnessLane: true,
    momentsFilter: "markers",
    momentsSort: "time",
    highlightsSort: "rank",
    highlightsShowIgnored: true,
    volume: 0.25,
    muted: true,
  });
  expect(state).toMatchObject({ leftWidth: 264, rightWidth: 344, timelineHeight: 315, clipLaneHeight: null, libraryOpen: true, bottomTab: "export" });
});

test("that happens once, and the old version finds its own as it left it", async () => {
  const old = JSON.stringify(V011);
  stored.set("ui", old);
  (await start()).getState().set({ leftWidth: 300, volume: 0.5 });
  expect(stored.get("ui")).toBe(old);

  // The older version, used again meanwhile, changes nothing here.
  stored.set("ui", JSON.stringify({ ...V011, theme: "dark", volume: 1 }));
  expect((await start()).getState()).toMatchObject({ theme: "light", volume: 0.5, leftWidth: 300 });
});

test("it also happens once if nothing is changed before the next start", async () => {
  stored.set("ui", JSON.stringify(V011));
  await start();
  stored.set("ui", JSON.stringify({ ...V011, theme: "dark" }));
  expect((await start()).getState().theme).toBe("light");
});

test("sizes, hidden panels and tracks, and Export's fold are there after a restart", async () => {
  const layout = { leftWidth: 300, rightWidth: 400, exportHeight: 200, timelineHeight: 260, jobsHeight: 240, libraryOpen: false, jobsOpen: false, rightOpen: false, exportFolded: true, bottomTab: "info", hiddenTracks: ["exports"] } as const;
  (await start()).getState().set(layout);
  expect((await start()).getState()).toMatchObject(layout);
});

test("which of Highlights and Moments shows is not stored", async () => {
  (await start()).getState().set({ topTab: "moments" });
  expect((await start()).getState().topTab).toBe("highlights");
});

test("storage that can't be read gives the defaults", async () => {
  stored.set("ui", "{broken");
  expect((await start()).getState()).toMatchObject({ theme: "system", leftWidth: 264 });
});

test("collapsed games kept under a shortcut's 64-bit id are kept under its appid", async () => {
  stored.set("ui.v2", JSON.stringify({ collapsedGames: ["17456775015620935680", "730", "4064472163"] }));
  expect((await start()).getState().collapsedGames).toEqual(["4064472163", "730"]);
  expect((await start()).getState().collapsedGames).toEqual(["4064472163", "730"]);
});

test("a shortcut's game collapses under its appid, whichever id its recordings have", async () => {
  const ui = await start();
  ui.getState().toggleGame("17456775015620935680");
  expect(ui.getState().collapsedGames).toEqual(["4064472163"]);
  ui.getState().toggleGame("4064472163");
  expect(ui.getState().collapsedGames).toEqual([]);
});

test("preferences of a version without Track lanes open with them on, and switching them off is kept", async () => {
  // What v0.16 keeps: nothing about the lanes.
  stored.set("ui.v2", JSON.stringify({ leftWidth: 300, loudnessLane: true, hiddenTracks: ["mic"] }));
  const ui = await start();
  expect(ui.getState()).toMatchObject({ trackLanes: true, hiddenTracks: ["mic"], leftWidth: 300 });
  ui.getState().set({ trackLanes: false });
  expect((await start()).getState()).toMatchObject({ trackLanes: false, hiddenTracks: ["mic"] });
});
