import { expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getExportedClips: vi.fn() }));
vi.mock("../bindings", () => ({ commands: mocks }));

const { useExportedClips } = await import("./exportedClips");

it("says why a recording's exports can't be read, until they are", async () => {
  mocks.getExportedClips.mockResolvedValueOnce({ status: "error", error: { kind: "parse", message: "broken log" } });
  await useExportedClips.getState().load("a");
  expect(useExportedClips.getState()).toMatchObject({ id: "a", clips: [], error: "broken log" });
  mocks.getExportedClips.mockResolvedValue({ status: "ok", data: [{ path: "/clip.mp4" }] });
  await useExportedClips.getState().load("a");
  expect(useExportedClips.getState()).toMatchObject({ clips: [{ path: "/clip.mp4" }], error: null });
});
