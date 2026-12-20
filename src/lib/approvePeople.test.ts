import { describe, expect, it } from "vitest";
import type { Tag } from "../bindings";
import { initialPeople } from "./approvePeople";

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
    const guessed = [{ tagId: 99, name: "Guest" }, { tagId: 1, name: "Nico" }];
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
