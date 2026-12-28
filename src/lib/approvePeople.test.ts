import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Tag } from "../bindings";

const mocks = vi.hoisted(() => ({ getFireshareLastPeople: vi.fn(), getGuessedPeople: vi.fn() }));
vi.mock("../bindings", () => ({ commands: mocks }));

import { initialPeople, loadPeople, tagOfKey } from "./approvePeople";

const tag = (id: number, name: string): Tag => ({ id, name, color: null });
const offered = [tag(1, "Nico"), tag(2, "Jan"), tag(3, "Lena")];

describe("initialPeople", () => {
  it("ticks the offered tags whose id matches a guessed person", () => {
    expect(initialPeople(offered, [{ tagId: 2, name: "Jan" }], ["Nico"])).toEqual(["Jan"]);
  });

  it("matches the tag id before the name, so a renamed Person still counts", () => {
    // Guessed under the old name "Janni"; the tag was renamed to "Jan" since.
    expect(initialPeople(offered, [{ tagId: 2, name: "Janni" }], [])).toEqual(["Jan"]);
    // The id wins over a name that belongs to another offered tag.
    expect(initialPeople(offered, [{ tagId: 3, name: "Nico" }], [])).toEqual(["Lena"]);
  });

  it("falls back to the name when no offered tag has the id", () => {
    expect(initialPeople(offered, [{ tagId: 99, name: "Lena" }], [])).toEqual(["Lena"]);
  });

  it("drops a guess whose tag isn't offered, keeping the others", () => {
    const guessed = [{ tagId: 99, name: "Guest" }, { tagId: null, name: "Nico" }];
    expect(initialPeople(offered, guessed, ["Jan"])).toEqual(["Nico"]);
  });

  it("falls back to last people when no guess matches an offered tag", () => {
    expect(initialPeople(offered, [{ tagId: 99, name: "Guest" }], ["Jan", "Lena"])).toEqual(["Jan", "Lena"]);
  });

  it("falls back to last people when nobody was guessed", () => {
    expect(initialPeople(offered, [], ["Lena"])).toEqual(["Lena"]);
  });

  it("offers only tags the server has when falling back to last people", () => {
    expect(initialPeople(offered, [], ["Lena", "Gone"])).toEqual(["Lena"]);
  });

  it("ticks nobody with no guesses and no last people", () => {
    expect(initialPeople(offered, [], [])).toEqual([]);
  });

  it("lists each tag once, in the server's order", () => {
    const guessed = [{ tagId: 3, name: "Lena" }, { tagId: 1, name: "Nico" }, { tagId: 3, name: "Lena" }];
    expect(initialPeople(offered, guessed, [])).toEqual(["Nico", "Lena"]);
  });
});

describe("the people a picker starts with", () => {
  const range = { recording: "rec", offsetS: 0, segments: [{ startS: 10, endS: 20 }] };
  const ok = <T,>(data: T) => Promise.resolve({ status: "ok", data });
  const starting = async (clip: typeof range | null) => {
    const { guessed, last } = await loadPeople(clip);
    return initialPeople(offered, guessed, last);
  };

  beforeEach(() => {
    mocks.getFireshareLastPeople.mockReset().mockReturnValue(ok(["Lena"]));
    mocks.getGuessedPeople.mockReset().mockReturnValue(ok([{ tagId: 2, name: "Jan" }]));
  });

  it("are those guessed in the range", async () => {
    expect(await starting(range)).toEqual(["Jan"]);
    expect(mocks.getGuessedPeople).toHaveBeenCalledWith("rec", 0, [{ startS: 10, endS: 20 }]);
  });

  it("are the last ones for a range nobody was guessed in", async () => {
    mocks.getGuessedPeople.mockReturnValue(ok([]));
    expect(await starting(range)).toEqual(["Lena"]);
  });

  it("are the last ones without a known range, and nothing is looked up", async () => {
    expect(await starting(null)).toEqual(["Lena"]);
    expect(mocks.getGuessedPeople).not.toHaveBeenCalled();
  });

  it("are none, not an error, when neither can be read", async () => {
    const failed = () => Promise.resolve({ status: "error", error: { kind: "io", message: "no" } });
    mocks.getFireshareLastPeople.mockImplementation(failed);
    mocks.getGuessedPeople.mockImplementation(failed);
    expect(await starting(range)).toEqual([]);
  });
});

describe("the number keys of a picker", () => {
  it("name the first nine tags in the server's order", () => {
    const many = Array.from({ length: 11 }, (_, i) => tag(i + 1, `T${i + 1}`));
    expect(tagOfKey(many, "1")?.name).toBe("T1");
    expect(tagOfKey(many, "9")?.name).toBe("T9");
    for (const key of ["0", "10", "a", "Enter"]) expect(tagOfKey(many, key)).toBeUndefined();
    expect(tagOfKey(offered, "4")).toBeUndefined();
  });
});
