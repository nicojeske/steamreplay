import { describe, expect, it } from "vitest";
import { type BlockItem, type PlacedBlock, blocksHeight, highlightRows, inSight, joiningLines, layOut, segmentAt } from "./blockLayout";

/** 1 px per second, 600 px in sight from 0 unless said otherwise. */
const lane = (start = 0, end = 600, width = 600) => ({ view: { start, end }, width });
const block = (startS: number, endS: number, titleW = 100): BlockItem => ({ segments: [{ startS, endS }], titleW });
const placeBlocks = (items: BlockItem[], on: ReturnType<typeof lane>, rows: number) => inSight(layOut(items, on, rows), on.width);
const byIndex = (placed: PlacedBlock[]) => [...placed].sort((a, b) => a.index - b.index);
const rowsOf = (placed: PlacedBlock[]) => byIndex(placed).map((p) => p.row);
const titled = (placed: PlacedBlock[]) => byIndex(placed).map((p) => p.title !== null && p.title.place !== "icon");

describe("blocks with rows to stack titles into", () => {
  it("keeps titles that don't meet in the first row", () => {
    const placed = placeBlocks([block(0, 10), block(110, 120)], lane(), 3);
    expect(rowsOf(placed)).toEqual([0, 0]);
    expect(placed[0]).toMatchObject({ x: 0, w: 100, title: { x: 0, w: 100, place: "frame" } });
  });

  it("puts each title into the first row that is free at its place", () => {
    // The second meets the first; the third fits behind the first again.
    expect(rowsOf(placeBlocks([block(0, 10), block(50, 60), block(110, 120)], lane(), 3))).toEqual([0, 1, 0]);
  });

  it("shows only the block where no row is free, in the row that is free the soonest", () => {
    const placed = placeBlocks([block(0, 10, 150), block(20, 30, 60), block(40, 50)], lane(), 2);
    expect(titled(placed)).toEqual([true, true, false]);
    expect(byIndex(placed)[2]).toMatchObject({ row: 1, x: 40, w: 10 });
  });

  it("cuts a long title off, but not below its block's length", () => {
    const placed = byIndex(placeBlocks([block(0, 10, 500), block(200, 500, 500)], lane(), 2));
    expect(placed.map((p) => p.w)).toEqual([190, 300]);
  });

  it("keeps the rows while panning, also with what is out of sight", () => {
    const items = [block(0, 10), block(50, 60), block(80, 95)];
    expect(rowsOf(placeBlocks(items, lane(), 3))).toEqual([0, 1, 2]);
    expect(placeBlocks(items, lane(70, 670), 3).map((p) => [p.index, p.row])).toEqual([[2, 2]]);
  });

  it("keeps the title in sight while the block's start is not", () => {
    const [p] = placeBlocks([block(0, 400)], lane(300, 900), 2);
    expect(p.title!.x).toBeLessThanOrEqual(0);
    expect(p.title!.x).toBeGreaterThan(-10);
    expect(p.x + p.w).toBe(100);
  });

  it("needs fewer rows once zoomed in", () => {
    const items = [block(0, 10), block(50, 60)];
    expect(rowsOf(placeBlocks(items, lane(0, 600), 2))).toEqual([0, 1]);
    expect(rowsOf(placeBlocks(items, lane(0, 200), 2))).toEqual([0, 0]);
  });
});

describe("blocks with one row", () => {
  it("puts the title into its block when it is long enough", () => {
    const [p] = placeBlocks([block(100, 200)], lane(), 1);
    expect(p).toMatchObject({ x: 100, w: 100, title: { x: 100, w: 100, place: "in" } });
  });

  it("puts it beside a short block, up to the next one", () => {
    const placed = byIndex(placeBlocks([block(100, 110), block(180, 190)], lane(), 1));
    expect(placed[0].title).toMatchObject({ place: "beside" });
    expect(placed[0].title!.x).toBeGreaterThan(110);
    expect(placed[0].title!.x + placed[0].title!.w).toBeLessThan(180);
    // The last one has all the room it asks for.
    expect(placed[1].title).toMatchObject({ place: "beside", w: 100 });
  });

  it("leaves it out where the next block is close, or another block lies there", () => {
    expect(titled(placeBlocks([block(100, 110), block(130, 330)], lane(), 1))).toEqual([false, true]);
    expect(titled(placeBlocks([block(100, 300), block(150, 160)], lane(), 1))).toEqual([true, false]);
  });

  it("leaves a title out where only a letter or two of it would show, unless it fits whole", () => {
    const beside = (titleW: number) => byIndex(placeBlocks([block(0, 10, titleW), block(70, 80)], lane(), 1))[0].title;
    expect(beside(100)).toBeNull();
    expect(beside(50)).toMatchObject({ place: "beside", w: 50 });
  });

  it("never writes two titles beside blocks that end together", () => {
    expect(titled(placeBlocks([block(100, 120), block(110, 120)], lane(), 1)).filter(Boolean)).toHaveLength(1);
  });

  it("writes into the longest free stretch when shorter blocks lie on top", () => {
    const [long] = byIndex(placeBlocks([block(100, 300), block(140, 150)], lane(), 1));
    expect(long.title).toMatchObject({ x: 150, w: 150, place: "in" });
  });

  it("uses the longest segment", () => {
    const item: BlockItem = { segments: [{ startS: 0, endS: 50 }, { startS: 100, endS: 200 }], titleW: 80 };
    expect(placeBlocks([item], lane(), 1)[0].title).toMatchObject({ x: 100, w: 100, place: "in" });
  });
});

describe("a block without room for its title", () => {
  const icon = (placed: PlacedBlock[], index: number) => placed.find((p) => p.index === index)!.title;
  it("keeps its icon where that fits, in one row and in several", () => {
    expect(icon(placeBlocks([block(100, 130), block(135, 335)], lane(), 1), 0)).toEqual({ x: 100, w: 30, place: "icon" });
    expect(icon(placeBlocks([block(0, 100), block(10, 110), block(20, 50)], lane(), 2), 2)).toEqual({ x: 20, w: 30, place: "icon" });
  });
  it("shows nothing when it is too short for that", () => {
    expect(icon(placeBlocks([block(100, 110), block(115, 315)], lane(), 1), 0)).toBeNull();
    expect(icon(placeBlocks([block(0, 100), block(10, 110), block(20, 30)], lane(), 2), 2)).toBeNull();
  });
});

describe("blocks with any number of rows", () => {
  it.each([1, 4])("draws blocks at least 4 px wide, one box per segment (%i)", (rows) => {
    const item: BlockItem = { segments: [{ startS: 10, endS: 11 }, { startS: 40, endS: 60 }], titleW: 100 };
    expect(placeBlocks([item], lane(), rows)[0].boxes).toEqual([
      { x: 10, w: 4, segment: 0 },
      { x: 40, w: 20, segment: 1 },
    ]);
  });

  it.each([1, 4])("leaves out what is out of sight and never draws far outside (%i)", (rows) => {
    const placed = placeBlocks([block(0, 10), block(5000, 5100), block(20, 4000)], lane(100, 101), rows);
    expect(placed.map((p) => p.index)).toEqual([2]);
    expect(placed[0].x).toBeGreaterThan(-10);
    expect(placed[0].x + placed[0].w).toBeLessThan(610);
  });

  it.each([1, 4])("draws a shorter block over a longer one, so that both can be clicked (%i)", (rows) => {
    const [long, short] = byIndex(placeBlocks([block(100, 500), block(200, 210, 20)], lane(), rows));
    expect(short.z).toBeGreaterThan(long.z);
  });
});

describe("segmentAt", () => {
  const boxes = [{ x: 10, w: 4, segment: 0 }, { x: 40, w: 20, segment: 1 }];
  it("finds the segment at the pointer, a little beside it too", () => {
    expect(segmentAt(boxes, 12)).toBe(0);
    expect(segmentAt(boxes, 15.5)).toBe(0);
    expect(segmentAt(boxes, 59)).toBe(1);
  });
  it("finds none in a gap or on the title behind", () => {
    expect(segmentAt(boxes, 25)).toBeNull();
    expect(segmentAt(boxes, 80)).toBeNull();
  });
});

describe("highlightRows", () => {
  it("grows with the room, from one row to six", () => {
    expect([0, 27, 49, 50, 119, 142, 500].map((room) => highlightRows(room, 30))).toEqual([1, 1, 1, 2, 5, 6, 6]);
  });
  it("has no more rows than blocks", () => {
    expect(highlightRows(500, 2)).toBe(2);
    expect(highlightRows(500, 0)).toBe(1);
  });
  it("fits the track into the room", () => {
    for (const room of [27, 60, 119, 200]) expect(blocksHeight(highlightRows(room, 30))).toBeLessThanOrEqual(room);
  });
});

describe("joiningLines", () => {
  const members = [block(-100, -90), block(300, 310), block(320, 330)];
  it("joins each with the next, across the rows", () => {
    // Middle of a row: 12, 35.
    expect(joiningLines(layOut(members, lane(-100, 500), 2), 600)).toEqual([
      [{ x: 2, y: 12 }, { x: 402, y: 12 }],
      [{ x: 402, y: 12 }, { x: 422, y: 35 }],
    ]);
  });
  it("cuts a line off at the lane's edges, at the same slope", () => {
    const [line] = joiningLines(layOut([block(0, 10), block(5, 15), block(400, 410)], lane(), 2).slice(1), 206);
    expect(line).toEqual([{ x: 7, y: 35 }, { x: 206, y: expect.closeTo(35 - (199 / 395) * 23) }]);
  });
  it("leaves out what is out of sight, and has none for one member", () => {
    expect(joiningLines(layOut(members, lane(400, 1000), 2), 600)).toEqual([]);
    expect(joiningLines(layOut([block(0, 10)], lane(), 2), 600)).toEqual([]);
  });
});
