import { describe, expect, it } from "vitest";
import { dragColumn, fitWindow, type Layout, type Screen } from "./windowFit";

const DEFAULT: Layout = {
  libraryOpen: true,
  jobsOpen: true,
  leftWidth: 264,
  rightWidth: 344,
  rightOpen: true,
  draggedColumns: null,
  jobsHeight: 190,
  exportHeight: 296,
  exportFolded: false,
  timelineHeight: 315,
  floating: null,
  exportUnfolded: false,
};

/** At `width`×`height`, with the default layout but for `over`. */
const at = (width: number, height: number, over: Partial<Layout> = {}, screen: Screen = "recording") =>
  fitWindow({ width, height }, screen, Object.freeze({ ...DEFAULT, ...over }));

const columns = ({ left, middle, right }: ReturnType<typeof at>) => ({ left, middle, right });

describe("a recording", () => {
  it.each([
    ["1440×900", 1440, 900, { left: 264, middle: 736, right: 344, timelineHeight: 315, exportFolded: false }],
    ["1280×672", 1280, 672, { left: 232, middle: 640, right: 312, timelineHeight: 230, exportFolded: true }],
    ["1100×680", 1100, 680, { left: 0, middle: 666, right: 344, timelineHeight: 230, exportFolded: true }],
    ["960×600", 960, 600, { left: 0, middle: 570, right: 300, timelineHeight: 230, exportFolded: true }],
  ])("at %s", (_, width, height, shown) => {
    expect(at(width, height)).toMatchObject(shown);
  });

  it("narrows both columns once the middle would get under 640", () => {
    expect(columns(at(1344, 900))).toEqual({ left: 264, middle: 640, right: 344 });
    expect(columns(at(1334, 900))).toEqual({ left: 259, middle: 640, right: 339 });
  });

  it("hides the left column where the middle would get under 560, and gives the right one its width back", () => {
    expect(columns(at(1176, 900))).toEqual({ left: 220, middle: 560, right: 300 });
    expect(columns(at(1175, 900))).toEqual({ left: 0, middle: 741, right: 344 });
  });

  it("never hides the right column, however wide it is stored", () => {
    expect(columns(at(960, 600, { rightWidth: 560 }))).toEqual({ left: 0, middle: 570, right: 300 });
  });

  it("narrows wider stored columns by the same rule", () => {
    expect(columns(at(1440, 900, { leftWidth: 480, rightWidth: 560 }))).toEqual({ left: 312, middle: 640, right: 392 });
    expect(columns(at(1176, 900, { leftWidth: 480, rightWidth: 560 }))).toEqual({ left: 220, middle: 560, right: 300 });
    expect(columns(at(1920, 900, { leftWidth: 480, rightWidth: 560 }))).toEqual({ left: 480, middle: 784, right: 560 });
  });

  it("shows no column that is closed, and gives the other one the room", () => {
    expect(columns(at(1100, 900, { rightOpen: false }))).toEqual({ left: 264, middle: 746, right: 0 });
    expect(columns(at(1440, 900, { libraryOpen: false, jobsOpen: false }))).toEqual({ left: 0, middle: 1006, right: 344 });
  });

  it("lowers the timeline to 230 so that the video keeps 360, and only then the video", () => {
    expect(at(1440, 778).timelineHeight).toBe(315);
    expect(at(1440, 777).timelineHeight).toBe(314);
    expect(at(1440, 693).timelineHeight).toBe(230);
    expect(at(1440, 692).timelineHeight).toBe(230);
  });

  it("leaves a timeline that is stored lower than that", () => {
    expect(at(1440, 600, { timelineHeight: 180 }).timelineHeight).toBe(180);
  });

  it("folds Export where Highlights would get less than 400", () => {
    expect(at(1440, 763)).toMatchObject({ exportFolded: false, exportHeight: 296 });
    expect(at(1440, 762).exportFolded).toBe(true);
    expect(at(1440, 900, { exportHeight: 500 }).exportFolded).toBe(true);
  });

  it("unfolds that Export on demand, and still leaves room for the highlights", () => {
    expect(at(960, 600, { exportUnfolded: true })).toMatchObject({ exportFolded: false, exportHeight: 296 });
    expect(at(960, 600, { exportUnfolded: true, exportFolded: true }).exportFolded).toBe(false);
    expect(at(960, 600, { exportUnfolded: true, exportHeight: 560 }).exportHeight).toBe(373);
  });

  it("keeps the fold the user set in a large window", () => {
    expect(at(1440, 900, { exportFolded: true }).exportFolded).toBe(true);
  });

  it("lowers Jobs, down to 120, only for the Library's 300", () => {
    expect(at(1440, 600).jobsHeight).toBe(190);
    expect(at(1440, 767, { jobsHeight: 400 }).jobsHeight).toBe(400);
    expect(at(1440, 766, { jobsHeight: 400 }).jobsHeight).toBe(399);
    expect(at(1440, 400, { jobsHeight: 400 }).jobsHeight).toBe(120);
  });
});

describe("a clip", () => {
  it.each([
    ["1440×900", 1440, 900, { left: 264, middle: 1122, clipTracksMax: 445, clipNarrow: false }],
    ["1280×672", 1280, 672, { left: 246, middle: 980, clipTracksMax: 217, clipNarrow: false }],
    ["1100×680", 1100, 680, { left: 0, middle: 1052, clipTracksMax: 225, clipNarrow: false }],
    ["960×600", 960, 600, { left: 0, middle: 912, clipTracksMax: 190, clipNarrow: true }],
  ])("at %s", (_, width, height, shown) => {
    expect(at(width, height, {}, "clip")).toMatchObject({ ...shown, right: 0 });
  });

  it("narrows the left column below 1298 and hides it below 1154", () => {
    expect(columns(at(1298, 900, {}, "clip"))).toEqual({ left: 264, middle: 980, right: 0 });
    expect(columns(at(1297, 900, {}, "clip"))).toEqual({ left: 263, middle: 980, right: 0 });
    expect(columns(at(1154, 900, {}, "clip"))).toEqual({ left: 220, middle: 880, right: 0 });
    expect(columns(at(1153, 900, {}, "clip"))).toEqual({ left: 0, middle: 1105, right: 0 });
  });

  it("is narrow below 960 px of its own width", () => {
    expect(at(1008, 900, {}, "clip").clipNarrow).toBe(false);
    expect(at(1007, 900, {}, "clip").clipNarrow).toBe(true);
  });
});

it("without a recording there is no right column", () => {
  expect(columns(at(1440, 900, {}, "none"))).toEqual({ left: 264, middle: 1122, right: 0 });
  expect(columns(at(960, 600, {}, "none"))).toEqual({ left: 264, middle: 642, right: 0 });
});

it("brings everything back in a larger window", () => {
  const layout = Object.freeze({ ...DEFAULT, leftWidth: 300, exportFolded: false });
  const before = fitWindow({ width: 1600, height: 1000 }, "recording", layout);
  fitWindow({ width: 960, height: 600 }, "recording", layout);
  expect(fitWindow({ width: 1600, height: 1000 }, "recording", layout)).toEqual(before);
  expect(before).toMatchObject({ left: 300, right: 344, timelineHeight: 315, exportFolded: false, jobsHeight: 190 });
});

describe("a floating panel", () => {
  it("floats only while the left column has no room", () => {
    expect(at(1100, 680, { floating: "library" })).toMatchObject({ leftHasRoom: false, floating: "library", left: 0 });
    expect(at(1440, 900, { floating: "library" })).toMatchObject({ leftHasRoom: true, floating: null, left: 264 });
  });

  it("floats also when both left panels are hidden", () => {
    expect(at(1100, 680, { libraryOpen: false, jobsOpen: false, floating: "jobs" }).floating).toBe("jobs");
  });
});

describe("dragging a column", () => {
  /** Drags in a window `width` wide; what is stored then, and what shows. */
  const drag = (width: number, side: "left" | "right", to: number, over: Partial<Layout> = {}, screen: Screen = "recording") => {
    const layout = { ...DEFAULT, ...over };
    const stored = { ...layout, ...dragColumn(fitWindow({ width, height: 900 }, screen, layout), side, to, layout) };
    return { stored, shown: columns(fitWindow({ width, height: 900 }, screen, stored)) };
  };

  it("stops where the middle has 560", () => {
    expect(at(1440, 900)).toMatchObject({ leftMax: 440, rightMax: 520 });
    expect(at(1280, 900)).toMatchObject({ leftMax: 312, rightMax: 392 });
    expect(at(2560, 900)).toMatchObject({ leftMax: 480, rightMax: 560 });
    expect(at(1440, 900, {}, "clip").leftMax).toBe(480);
    expect(at(1280, 900, {}, "clip").leftMax).toBe(346);
  });

  it("moves only that column, also where the window had narrowed both", () => {
    expect(drag(1280, "left", 272).shown).toEqual({ left: 272, middle: 600, right: 312 });
    expect(drag(1280, "left", 222).shown).toEqual({ left: 222, middle: 650, right: 312 });
    expect(drag(1280, "right", 392).shown).toEqual({ left: 232, middle: 560, right: 392 });
    expect(drag(1100, "right", 450).shown).toEqual({ left: 0, middle: 560, right: 450 });
    expect(drag(1280, "left", 300, {}, "clip").shown).toEqual({ left: 300, middle: 926, right: 0 });
  });

  it("stores only that column's width: the other one is back in a larger window", () => {
    const { stored } = drag(1280, "left", 272);
    expect(stored).toMatchObject({ leftWidth: 272, rightWidth: 344 });
    expect(columns(fitWindow({ width: 1290, height: 900 }, "recording", stored))).toEqual({ left: 272, middle: 600, right: 322 });
    expect(columns(fitWindow({ width: 1440, height: 900 }, "recording", stored))).toEqual({ left: 272, middle: 728, right: 344 });
  });

  it("narrows on from there in a smaller window", () => {
    const { stored } = drag(1280, "left", 272);
    expect(columns(fitWindow({ width: 1216, height: 900 }, "recording", stored))).toEqual({ left: 220, middle: 600, right: 300 });
    expect(columns(fitWindow({ width: 1175, height: 900 }, "recording", stored))).toEqual({ left: 0, middle: 741, right: 344 });
  });

  it("counts only for the columns that were in sight, and not where a clip needs more room", () => {
    const { stored } = drag(1280, "left", 272);
    expect(columns(fitWindow({ width: 1280, height: 900 }, "recording", { ...stored, rightOpen: false }))).toEqual({ left: 272, middle: 918, right: 0 });
    const wide = drag(960, "left", 300, { rightOpen: false });
    expect(wide.shown).toEqual({ left: 300, middle: 570, right: 0 });
    expect(columns(fitWindow({ width: 1200, height: 900 }, "clip", wide.stored))).toEqual({ left: 220, middle: 926, right: 0 });
  });

  it("is an ordinary size in a window with room for all", () => {
    expect(drag(1440, "left", 300).stored).toMatchObject({ leftWidth: 300, draggedColumns: null });
  });
});
