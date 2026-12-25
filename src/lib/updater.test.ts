import { beforeEach, describe, expect, it, vi } from "vitest";
import { commands } from "../bindings";
import { answerLeave, setClipEdits, useClipEditor } from "../state/clipEditor";
import { useExports } from "../state/exports";
import { useHighlights } from "../state/highlights";
import { withdrawClip } from "../state/reviewing";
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
  useClipEditor.setState({ entry: null, opening: null });
  useExports.setState({ jobs: [] });
  useHighlights.setState({ inFlight: [], gagJobs: [] });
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
    setClipEdits({ stored: false, error: "Offline.", lost: false, finishTyping: () => {}, flush: () => {}, discard: () => {} });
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

  it("lets Fireshare hear first that the open clip was left", async () => {
    const { update, install } = fakeUpdate();
    let answer = () => {};
    vi.spyOn(commands, "fireshareLeaveReviewing").mockReturnValueOnce(new Promise((r) => (answer = () => r({ status: "ok", data: null }))));
    withdrawClip({ videoId: "aa" });
    const installing = installUpdate(update, () => {});
    await new Promise((r) => setTimeout(r, 0));
    expect(install).not.toHaveBeenCalled();
    answer();
    expect(await installing).toBe(true);
  });

  /** A leave report that Fireshare has not answered yet, and what answers it. */
  const unansweredLeave = () => {
    let answer = () => {};
    vi.spyOn(commands, "fireshareLeaveReviewing").mockReturnValueOnce(new Promise((r) => (answer = () => r({ status: "ok", data: null }))));
    withdrawClip({ videoId: "aa" });
    return () => answer();
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it("waits for an export started while Fireshare hears that the clip was left", async () => {
    const { update, install } = fakeUpdate();
    const answer = unansweredLeave();
    const installing = installUpdate(update, () => {});
    await tick();
    useExports.setState({ jobs: [{ status: { kind: "running" } }] } as never);
    answer();
    await tick();
    expect(install).not.toHaveBeenCalled();
    useExports.setState({ jobs: [] });
    expect(await installing).toBe(true);
  });

  it("asks about a clip opened and edited while Fireshare hears that the clip before was left", async () => {
    const { update, install } = fakeUpdate();
    const answer = unansweredLeave();
    const installing = installUpdate(update, () => {});
    await tick();
    useClipEditor.setState({ entry: { videoId: "bb", url: "", title: "" } as never });
    setClipEdits({ stored: false, error: "Offline.", lost: false, finishTyping: () => {}, flush: () => {}, discard: () => {} });
    answer();
    await asked();
    expect(install).not.toHaveBeenCalled();
    answerLeave(false);
    expect(await installing).toBe(false);
  });

  it("waits for an export started while the download ran", async () => {
    const { update, download, install } = fakeUpdate();
    const job = (kind: "running" | "done") => ({ jobs: [{ status: { kind } }] }) as never;
    download.mockImplementation(async () => useExports.setState(job("running")));
    const installing = installUpdate(update, () => {});
    await new Promise((r) => setTimeout(r, 0));
    expect(install).not.toHaveBeenCalled();
    useExports.setState(job("done"));
    expect(await installing).toBe(true);
    expect(install).toHaveBeenCalledTimes(1);
  });

  const highlight = { recording: "rec", id: "h1", jobId: "j", title: "Boss", fraction: 0 };
  it.each([
    ["a highlight being saved", { inFlight: [{ ...highlight, phase: "saving" as const }] }],
    ["a highlight being uploaded", { inFlight: [{ ...highlight, phase: "uploading" as const }] }],
    ["a gag video", { gagJobs: [{ recording: "rec", gagId: "g1", jobId: "g", title: "The hat", phase: "making" as const, fraction: 0 }] }],
  ])("waits for %s", async (_, busy) => {
    const { update, install } = fakeUpdate();
    const waiting = vi.fn();
    useHighlights.setState(busy);
    const installing = installUpdate(update, () => {}, waiting);
    await new Promise((r) => setTimeout(r, 0));
    expect(waiting).toHaveBeenCalled();
    // An export that ends meanwhile doesn't end the wait.
    useExports.setState({ jobs: [] });
    await new Promise((r) => setTimeout(r, 0));
    expect(install).not.toHaveBeenCalled();
    useHighlights.setState({ inFlight: [], gagJobs: [] });
    expect(await installing).toBe(true);
    expect(install).toHaveBeenCalledTimes(1);
  });
});
