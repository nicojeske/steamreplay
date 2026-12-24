import { beforeEach, describe, expect, it } from "vitest";
import { shortcutFor, shortcutScreen, shortcutSections } from "../lib/shortcuts";
import { openJobs, openPanel, shownPanels, toggleLibrary, toggleRightPanel } from "./panels";
import { useUi } from "./ui";

const shown = (hasMedia = true) => shownPanels(useUi.getState(), hasMedia);

beforeEach(() => useUi.getState().set({ libraryOpen: true, rightOpen: true, topTab: "highlights", bottomTab: "export", exportFolded: false }));

describe("the right rail", () => {
  it("lights one icon of each group while both panels are in sight", () => {
    expect(shown()).toEqual(["highlights", "export"]);
  });

  it("opens the panel of an icon that isn't lit, and leaves the other group alone", () => {
    toggleRightPanel("info");
    expect(shown()).toEqual(["highlights", "info"]);
    toggleRightPanel("moments");
    expect(shown()).toEqual(["moments", "info"]);
  });

  it("closes the column with a lit icon, and opens it on what is picked next", () => {
    toggleRightPanel("export");
    expect(shown()).toEqual([]);
    toggleRightPanel("moments");
    expect(shown()).toEqual(["moments", "export"]);
  });

  it("doesn't light Export or Info while they are folded; their icons unfold them", () => {
    useUi.getState().set({ exportFolded: true });
    expect(shown()).toEqual(["highlights"]);
    toggleRightPanel("export");
    expect(shown()).toEqual(["highlights", "export"]);
  });

  it("has only Info for an empty recording, whatever was open or folded before", () => {
    useUi.getState().set({ exportFolded: true });
    expect(shown(false)).toEqual(["info"]);
    toggleRightPanel("info", false);
    expect(shown(false)).toEqual([]);
    toggleRightPanel("info", false);
    expect(shown(false)).toEqual(["info"]);
  });
});

it("asking for a panel shows it, also from a closed column or a folded panel", () => {
  useUi.getState().set({ rightOpen: false, bottomTab: "info", exportFolded: true });
  openPanel("export");
  expect(shown()).toEqual(["highlights", "export"]);
  // Asked for again, it stays.
  openPanel("export");
  expect(shown()).toEqual(["highlights", "export"]);
});

it("the Library hides and shows", () => {
  toggleLibrary();
  expect(useUi.getState().libraryOpen).toBe(false);
  toggleLibrary();
  expect(useUi.getState().libraryOpen).toBe(true);
});

it("asking for the jobs shows them, also from a hidden panel or To review", () => {
  useUi.getState().set({ jobsOpen: false, jobsTab: "review" });
  openJobs();
  expect(useUi.getState()).toMatchObject({ jobsOpen: true, jobsTab: "jobs" });
  // Asked for again, it stays.
  openJobs();
  expect(useUi.getState().jobsOpen).toBe(true);
});

describe("Highlights / Moments alone decides", () => {
  const key = (k: string) => shortcutFor({ key: k, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false } as KeyboardEvent);
  const keys = () => ["n", "p", "a", "x"].map(key);
  const firstGroup = () => shortcutSections(shortcutScreen({ inClipEditor: false, recordingOpen: true, topTab: useUi.getState().topTab }), "")[0].group;

  describe.each([
    ["with Export in sight", { bottomTab: "export" }],
    ["with Info in sight", { bottomTab: "info" }],
    ["with Export folded", { exportFolded: true }],
    ["with the right column closed", { rightOpen: false }],
  ] as const)("%s", (_, state) => {
    it("what N, P, A and X mean", () => {
      useUi.getState().set({ ...state, topTab: "highlights" });
      expect(keys()).toEqual(["nextHighlight", "prevHighlight", "approveHighlight", "ignoreHighlight"]);
      useUi.getState().set({ topTab: "moments" });
      expect(keys()).toEqual(["nextSpike", "prevSpike", undefined, undefined]);
    });

    it("which shortcuts are listed first", () => {
      useUi.getState().set({ ...state, topTab: "highlights" });
      expect(firstGroup()).toBe("Highlights");
      useUi.getState().set({ topTab: "moments" });
      expect(firstGroup()).toBe("Playback");
    });
  });
});
