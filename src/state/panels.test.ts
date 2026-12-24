import { beforeEach, describe, expect, it, vi } from "vitest";
import type { QueueEntry } from "../lib/reviewState";
import { shortcutFor, shortcutScreen, shortcutSections } from "../lib/shortcuts";
import { answerLeave, openClipEditor, setClipEdits, useClipEditor, type ClipEdits } from "./clipEditor";
import { openJobs, openPanel, shownPanels, toggleExportFold, toggleLeftPanel, toggleRightPanel } from "./panels";
import { openRecording, useRecordings } from "./recordings";
import { useUi } from "./ui";
import { currentFit, followWindow } from "./windowFit";

const commands = vi.hoisted(() => ({ getSession: () => new Promise(() => {}), getHighlights: () => new Promise(() => {}) }));
vi.mock("../bindings", () => ({ commands }));

/** The window of the app. */
const win = Object.assign(new EventTarget(), { innerWidth: 1440, innerHeight: 900 });
vi.stubGlobal("window", win);
followWindow();

function resize(innerWidth: number, innerHeight: number) {
  Object.assign(win, { innerWidth, innerHeight });
  win.dispatchEvent(new Event("resize"));
}

const shown = (hasMedia = true) => shownPanels({ ...useUi.getState(), exportFolded: currentFit().exportFolded }, hasMedia);
const floating = () => currentFit().floating;

beforeEach(() => {
  resize(1440, 900);
  useClipEditor.setState({ entry: null });
  useRecordings.setState({ selectedId: "rec", recording: { kind: "opening" } });
  useUi.getState().set({
    ...{ libraryOpen: true, jobsOpen: true, rightOpen: true, topTab: "highlights", bottomTab: "export", exportFolded: false },
    ...{ floating: null, exportUnfolded: false },
  });
});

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
  toggleLeftPanel("library");
  expect(useUi.getState().libraryOpen).toBe(false);
  toggleLeftPanel("library");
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

describe("in a window without room for the left column", () => {
  beforeEach(() => resize(960, 900));

  it("an icon floats its panel, one at a time, and closes it; nothing stored changes", () => {
    toggleLeftPanel("library");
    expect(floating()).toBe("library");
    toggleLeftPanel("jobs");
    expect(floating()).toBe("jobs");
    toggleLeftPanel("jobs");
    expect(floating()).toBe(null);
    expect(useUi.getState()).toMatchObject({ libraryOpen: true, jobsOpen: true });
  });

  it("asking for the jobs floats them, and leaves a hidden panel hidden in a larger window", () => {
    useUi.getState().set({ jobsOpen: false, jobsTab: "review" });
    openJobs();
    expect(floating()).toBe("jobs");
    expect(useUi.getState()).toMatchObject({ jobsOpen: false, jobsTab: "jobs" });
  });

  it("picking a recording closes it, also the one that is open", () => {
    toggleLeftPanel("library");
    void openRecording("rec");
    expect(floating()).toBe(null);
    toggleLeftPanel("library");
    void openRecording("other");
    expect(floating()).toBe(null);
  });

  it("so does picking a clip, unless the clip open now stays", async () => {
    const entry = (videoId: string) => ({ videoId }) as QueueEntry;
    toggleLeftPanel("jobs");
    await openClipEditor(entry("aa"));
    expect(floating()).toBe(null);

    setClipEdits({ stored: false, error: "Cannot reach the server.", reset: false, finishTyping: () => {}, flush: () => {}, discard: () => {} } satisfies ClipEdits);
    toggleLeftPanel("jobs");
    const opened = openClipEditor(entry("bb"));
    answerLeave(false);
    await opened;
    expect(floating()).toBe("jobs");
    setClipEdits(null);
  });
});

describe("Export in a window too low for it", () => {
  beforeEach(() => resize(1440, 680));

  it("is folded; its icons and its arrow unfold it, and the stored fold stays", () => {
    expect(shown()).toEqual(["highlights"]);
    toggleRightPanel("info");
    expect(shown()).toEqual(["highlights", "info"]);
    toggleExportFold();
    expect(shown()).toEqual(["highlights"]);
    toggleExportFold();
    expect(shown()).toEqual(["highlights", "info"]);
    expect(useUi.getState().exportFolded).toBe(false);
  });

  it("folds again after the window has been larger, not while it stays low", () => {
    openPanel("export");
    resize(1440, 700);
    expect(shown()).toEqual(["highlights", "export"]);
    resize(1440, 900);
    expect(shown()).toEqual(["highlights", "export"]);
    resize(1440, 680);
    expect(shown()).toEqual(["highlights"]);
  });

  it("is folded in a larger window if the user had folded it there", () => {
    useUi.getState().set({ exportFolded: true });
    openPanel("export");
    expect(shown()).toEqual(["highlights", "export"]);
    resize(1440, 900);
    expect(shown()).toEqual(["highlights"]);
    toggleExportFold();
    expect(useUi.getState().exportFolded).toBe(false);
  });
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
