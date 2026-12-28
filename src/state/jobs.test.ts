import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RecentEntry_Serialize as RecentEntry } from "../bindings";

const mocks = vi.hoisted(() => ({ getRecentExports: vi.fn(), removeRecentExport: vi.fn(), cancelJob: vi.fn(), getHighlights: vi.fn(), runExportJob: vi.fn(), publishGagVideo: vi.fn() }));
vi.mock("../bindings", () => ({ commands: mocks }));
vi.mock("@tauri-apps/api/core", () => ({ Channel: class {} }));

import type { Job, JobStatus } from "./exports";
import { useExports } from "./exports";
import type { FailedJob } from "./highlights";
import { useHighlights } from "./highlights";
import { cancelJob, clearFinishedJobs, jobList, loadRecentExports, removeJob, retryJob } from "./jobs";
import { useRecentExports } from "./recentExports";
import { toast, useToasts } from "./toasts";

const flush = () => new Promise((r) => setTimeout(r, 0));
const recent = (path: string): RecentEntry => ({ recording: "rec", entry: { path, finishedAt: "2026-12-23T10:00:00" }, exists: true }) as RecentEntry;
const job = (jobId: string, status: JobStatus, path: string | null = null): Job => ({ jobId, gameName: "Goblin Tunnels", export: null, path, upload: null, defaultTitle: "", label: "Upload", status });
const failure: FailedJob = { kind: "gag", jobId: "gag", recording: "rec", gagId: "g1", title: "The hat", message: "disk full", endedAt: 5, make: true, upload: null };
const doneJob = job("done", { kind: "done", path: "/v/ace.mp4", result: null, upload: null }, "/v/ace.mp4");

/** What the Clip ledger lists. */
let ledger: string[] = [];
const titles = () => jobList().finished.map((e) => e.title);
const entry = (title: string) => {
  const { active, finished } = jobList();
  return [...active, ...finished].find((e) => e.title === title)!;
};

beforeEach(async () => {
  ledger = ["/v/ace.mp4", "/v/old.mp4", "/v/older.mp4"];
  for (const m of Object.values(mocks)) m.mockReset();
  mocks.getRecentExports.mockImplementation(async () => ({ status: "ok", data: ledger.map(recent) }));
  mocks.removeRecentExport.mockImplementation(async (path: string) => {
    ledger = ledger.filter((p) => p !== path);
    return { status: "ok", data: null };
  });
  useExports.setState({ jobs: [] });
  useHighlights.setState({ inFlight: [], gagJobs: [], failedJobs: [] });
  useToasts.setState({ toasts: [] });
  await loadRecentExports();
});

it("says why the recent exports can't be read, until they are", async () => {
  mocks.getRecentExports.mockResolvedValueOnce({ status: "error", error: { kind: "parse", message: "broken ledger" } });
  await loadRecentExports();
  expect(useRecentExports.getState().error).toBe("broken ledger");
  expect(titles()).toHaveLength(3);
  await loadRecentExports();
  expect(useRecentExports.getState().error).toBeNull();
});

describe("Clear finished", () => {
  it("empties the section for good, recent exports included, and leaves what is under way", async () => {
    useExports.setState({ jobs: [doneJob, job("up", { kind: "running", phase: "upload", fraction: 0 }, "/v/old.mp4")] });
    useHighlights.setState({ failedJobs: [failure] });
    expect([...titles()].sort()).toEqual(["The hat", "ace.mp4", "older.mp4"]);
    const cleared = clearFinishedJobs();
    // At once, without waiting for the ledger.
    expect(titles()).toEqual([]);
    await cleared;
    expect(titles()).toEqual([]);
    expect(jobList().active.map((e) => e.title)).toEqual(["old.mp4"]);
    expect(ledger).toEqual(["/v/old.mp4"]);
    // The next start reads the ledger alone.
    useExports.setState({ jobs: [] });
    await loadRecentExports();
    expect(titles()).toEqual(["old.mp4"]);
  });

  it("shows an export again that could not be hidden, and says why", async () => {
    mocks.removeRecentExport.mockImplementation(async (path: string) => {
      if (path === "/v/old.mp4") return { status: "error", error: { kind: "io", message: "no space" } };
      ledger = ledger.filter((p) => p !== path);
      return { status: "ok", data: null };
    });
    await clearFinishedJobs();
    expect(titles()).toEqual(["old.mp4"]);
    expect(useToasts.getState().toasts.map((t) => t.text)).toEqual(["no space"]);
  });
});

describe("removing one row", () => {
  it("doesn't bring the recent export of a finished job back", async () => {
    useExports.setState({ jobs: [doneJob] });
    await removeJob(entry("ace.mp4"));
    expect(useExports.getState().jobs).toEqual([]);
    expect(titles()).toEqual(["old.mp4", "older.mp4"]);
    expect(ledger).toEqual(["/v/old.mp4", "/v/older.mp4"]);
  });

  it("works for a recent export and a failed highlight or gag job", async () => {
    useHighlights.setState({ failedJobs: [failure] });
    await removeJob(entry("The hat"));
    expect(useHighlights.getState().failedJobs).toEqual([]);
    expect(mocks.removeRecentExport).not.toHaveBeenCalled();
    await removeJob(entry("old.mp4"));
    expect(titles()).toEqual(["ace.mp4", "older.mp4"]);
  });
});

describe("Cancel and Retry of a row", () => {
  it("cancel every kind of job under way", () => {
    useExports.setState({ jobs: [job("run", { kind: "running", phase: "upload", fraction: 0 }, "/v/a.mp4"), job("wait", { kind: "queued" }, "/v/b.mp4")] });
    useHighlights.setState({
      inFlight: [{ recording: "rec", id: "h1", jobId: "highlight", title: "Boss", phase: "saving", fraction: 0 }],
      gagJobs: [{ recording: "rec", gagId: "g1", jobId: "gag", title: "The hat", phase: "making", fraction: 0 }],
    });
    for (const e of jobList().active) cancelJob(e);
    expect(mocks.cancelJob.mock.calls.flat()).toEqual(["run", "highlight", "gag"]);
    expect(entry("b.mp4").state).toBe("cancelled");
  });

  it("retry a failed gag video from its row", async () => {
    mocks.getHighlights.mockResolvedValue({ status: "ok", data: { records: [], gags: [] } });
    useHighlights.setState({ failedJobs: [failure] });
    retryJob(entry("The hat"));
    await flush();
    expect(mocks.getHighlights).toHaveBeenCalledWith("rec", 0);
  });
});

describe("the toast of a failed job", () => {
  const texts = () => useToasts.getState().toasts.map((t) => t.text);
  const couldNotUpload = (name: string, why: string) => `Could not upload “${name}”: ${why}.`;
  const failed = (message: string) => ({ status: "ok", data: { kind: "failed", phase: "upload", error: { kind: "io", message }, path: null } });
  const upload = (path: string) => useExports.getState().enqueue({ gameName: "Goblin Tunnels", export: null, path, upload: null, defaultTitle: "", label: "Upload" });
  const failGag = async () => {
    mocks.publishGagVideo.mockResolvedValueOnce(failed("disk full"));
    mocks.getHighlights.mockResolvedValue({ status: "ok", data: { records: [], gags: [{ id: "g1", title: "The hat", members: [] }] } });
    useHighlights.setState({ failedJobs: [failure] });
    retryJob(entry("The hat"));
    await vi.waitFor(() => expect(texts()).toHaveLength(1));
  };

  it("goes when the job is cleared, and only its own", async () => {
    mocks.runExportJob.mockResolvedValueOnce(failed("no answer")).mockResolvedValueOnce(failed("refused"));
    upload("/v/a.mp4");
    upload("/v/b.mp4");
    await vi.waitFor(() => expect(texts()).toEqual([couldNotUpload("a.mp4", "no answer"), couldNotUpload("b.mp4", "refused")]));
    await removeJob(entry("a.mp4"));
    expect(texts()).toEqual([couldNotUpload("b.mp4", "refused")]);
    toast.info("Link copied");
    await clearFinishedJobs();
    expect(texts()).toEqual(["Link copied"]);
  });

  it("goes when an upload is sent again, and a new failure has its own", async () => {
    mocks.runExportJob.mockResolvedValueOnce(failed("no answer")).mockResolvedValueOnce(failed("refused"));
    upload("/v/a.mp4");
    await vi.waitFor(() => expect(texts()).toEqual([couldNotUpload("a.mp4", "no answer")]));
    upload("/v/a.mp4");
    expect(texts()).toEqual([]);
    await vi.waitFor(() => expect(texts()).toEqual([couldNotUpload("a.mp4", "refused")]));
  });

  it("goes when a gag video is retried from its row", async () => {
    await failGag();
    mocks.publishGagVideo.mockReturnValue(new Promise(() => {}));
    retryJob(entry("The hat"));
    await vi.waitFor(() => expect(jobList().active).toHaveLength(1));
    expect(texts()).toEqual([]);
  });
});
