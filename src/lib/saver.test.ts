import { describe, expect, it } from "vitest";
import { joinStates, type SaveStatus } from "./saver";

const state = (status: SaveStatus, error: string | null = null) => ({ status, error });

describe("joinStates", () => {
  it("says saved only when neither side has something left to store", () => {
    expect(joinStates(state("idle"), state("saved")).status).toBe("saved");
    expect(joinStates(state("saved"), state("pending")).status).toBe("pending");
    expect(joinStates(state("error", "Offline."), state("saved"))).toEqual(state("error", "Offline."));
    expect(joinStates(state("saved"), state("error", "Offline."))).toEqual(state("error", "Offline."));
  });

  it("keeps the failure while one side saves again", () => {
    expect(joinStates(state("saving"), state("error", "Offline."))).toEqual(state("saving", "Offline."));
  });
});
