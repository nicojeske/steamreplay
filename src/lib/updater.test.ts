import { beforeEach, describe, expect, it, vi } from "vitest";
import { answerLeave, setClipEdits, useClipEditor } from "../state/clipEditor";
import { installUpdate, type Update } from "./updater";

const relaunch = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch }));

const fakeUpdate = () => {
  const download = vi.fn(() => Promise.resolve());
  const install = vi.fn(() => Promise.resolve());
  return { update: { download, install } as unknown as Update, download, install };
};

const asked = () => vi.waitFor(() => expect(useClipEditor.getState().asking).toBe(true));

beforeEach(() => {
  relaunch.mockClear();
  setClipEdits(null);
});

describe("installUpdate", () => {
  it("installs and restarts when no edit is waiting", async () => {
    const { update, install } = fakeUpdate();
    expect(await installUpdate(update, () => {})).toBe(true);
    expect(install).toHaveBeenCalledTimes(1);
    expect(relaunch).toHaveBeenCalledTimes(1);
  });

  it("asks before it installs over an unsaved edit, and downloads only once", async () => {
    const { update, download, install } = fakeUpdate();
    setClipEdits({ stored: false, error: "Offline.", reset: false, finishTyping: () => {}, flush: () => {}, discard: () => {} });
    const first = installUpdate(update, () => {});
    await asked();
    answerLeave(false);
    expect(await first).toBe(false);
    expect(install).not.toHaveBeenCalled();
    expect(relaunch).not.toHaveBeenCalled();

    const second = installUpdate(update, () => {});
    await asked();
    answerLeave(true);
    expect(await second).toBe(true);
    expect(download).toHaveBeenCalledTimes(1);
    expect(relaunch).toHaveBeenCalledTimes(1);
  });
});
