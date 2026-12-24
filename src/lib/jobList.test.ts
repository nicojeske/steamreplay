import { describe, expect, it } from "vitest";
import type { ExportResult, RecentEntry_Serialize as RecentEntry } from "../bindings";
import type { Job, JobStatus } from "../state/exports";
import type { FailedJob, GagJob, InFlight } from "../state/highlights";
import { joinJobs, type JobSources } from "./jobList";

const segments = [{ startS: 1, endS: 8 }];
const at = (time: string) => new Date(`2026-12-24T${time}`).getTime();

/** An export of the queue called `name`. */
const queued = (name: string, status: JobStatus, over: Partial<Job> = {}): Job => ({
  jobId: name,
  gameName: "Goblin Tunnels",
  export: { sessionId: "rec", segments, name, dir: null, opts: {} as never, preset: "original" },
  path: null,
  upload: null,
  defaultTitle: "Goblin Tunnels",
  label: "Original quality",
  status,
  ...over,
});
const done = (path: string): JobStatus => ({ kind: "done", path, result: { path } as ExportResult, upload: null });
const running: JobStatus = { kind: "running", phase: "export", fraction: 0.4 };

const highlight = (over: Partial<InFlight> = {}): InFlight => ({ recording: "rec", id: "h1", jobId: "highlight", title: "Boss dies", phase: "saving", fraction: 0.2, ...over });
const gag = (over: Partial<GagJob> = {}): GagJob => ({ recording: "rec", gagId: "g1", jobId: "gag", title: "The goblin's hat", phase: "making", fraction: 0.7, ...over });
const failure = (over: Partial<FailedJob> = {}): FailedJob =>
  ({ kind: "upload", recording: "rec", id: "h2", gameName: "Goblin Tunnels", jobId: "failure", title: "Bridge holds", message: "refused", endedAt: at("12:00"), ...over }) as FailedJob;
const recent = (path: string, finishedAt = "2026-12-23T10:00:00", exists = true): RecentEntry =>
  ({ recording: "rec", entry: { path, finishedAt, segments, gameName: "Goblin Tunnels" }, exists }) as RecentEntry;

const join = (over: Partial<JobSources>) => joinJobs({ queue: [], highlights: [], gags: [], failed: [], recent: [], ...over });
const titles = (list: readonly { title: string }[]) => list.map((e) => e.title);

describe("the joined list of jobs", () => {
  it("is empty without any", () => {
    expect(join({})).toEqual({ active: [], finished: [], running: 0, waiting: 0, failed: 0 });
  });

  it("has the running ones of every kind on top, then the waiting ones in the order they will run", () => {
    const list = join({
      queue: [queued("first", { kind: "queued" }), queued("second", { kind: "queued" }), queued("now", running)],
      highlights: [highlight()],
      gags: [gag()],
    });
    expect(titles(list.active)).toEqual(["now", "Boss dies", "The goblin's hat", "first", "second"]);
    expect(list.active.map((e) => e.state)).toEqual(["running", "running", "running", "waiting", "waiting"]);
    expect(list.active.slice(0, 3).map((e) => e.fraction)).toEqual([0.4, 0.2, 0.7]);
    expect(list).toMatchObject({ finished: [], running: 3, waiting: 2, failed: 0 });
  });

  it("has what ended below, the newest first, whatever it was", () => {
    const list = join({
      queue: [
        queued("a", done("/v/a.mp4"), { endedAt: at("11:00") }),
        queued("b", { kind: "failed", message: "disk full", path: null }, { endedAt: at("13:00") }),
        queued("c", { kind: "cancelled" }, { endedAt: at("12:30") }),
      ],
      failed: [failure()],
      recent: [recent("/v/yesterday.mp4"), recent("/v/older.mp4", "2026-12-20T10:00:00")],
    });
    expect(titles(list.finished)).toEqual(["b", "c", "Bridge holds", "a.mp4", "yesterday.mp4", "older.mp4"]);
    expect(list.finished.map((e) => e.state)).toEqual(["failed", "cancelled", "failed", "done", "done", "done"]);
    expect(list).toMatchObject({ active: [], running: 0, waiting: 0, failed: 2 });
  });

  it("calls an export without a name by its game, and one that only uploads by its file", () => {
    const unnamed = queued("", { kind: "queued" });
    const list = join({
      queue: [
        { ...unnamed, export: { ...unnamed.export!, name: null } },
        queued("upload", { kind: "queued" }, { export: null, path: "/v/old.mp4" }),
      ],
    });
    expect(titles(list.active)).toEqual(["Goblin Tunnels", "old.mp4"]);
  });
});

describe("a clip is listed once", () => {
  const both = [recent("/v/ace.mp4"), recent("/v/old.mp4")];

  it("a finished export stands for its recent one, and knows whether the file is there", () => {
    const list = join({ queue: [queued("ace", done("/v/ace.mp4"), { endedAt: at("11:00") })], recent: [recent("/v/ace.mp4", undefined, false), both[1]] });
    expect(titles(list.finished)).toEqual(["ace.mp4", "old.mp4"]);
    expect(list.finished.map((e) => e.missing)).toEqual([true, false]);
  });

  it("while it uploads, waits to, or its upload failed or was cancelled", () => {
    const states: JobStatus[] = [
      { kind: "running", phase: "upload", fraction: 0.5, file: "/v/ace.mp4" },
      { kind: "failed", message: "refused", path: "/v/ace.mp4" },
      { kind: "cancelled", path: "/v/ace.mp4" },
    ];
    for (const status of states) {
      const list = join({ queue: [queued("ace", status, { endedAt: at("11:00") })], recent: both });
      expect([...titles(list.active), ...titles(list.finished)]).toHaveLength(2);
    }
    const waiting = join({ queue: [queued("u", { kind: "queued" }, { export: null, path: "/v/old.mp4" })], recent: both });
    expect(titles(waiting.active)).toEqual(["old.mp4"]);
    expect(titles(waiting.finished)).toEqual(["ace.mp4"]);
  });

  it("as its latest job when several had the same file", () => {
    const upload = (jobId: string, status: JobStatus, endedAt?: number) => queued(jobId, status, { export: null, path: "/v/ace.mp4", endedAt });
    const failed: JobStatus = { kind: "failed", message: "refused", path: "/v/ace.mp4" };
    const ended = join({ queue: [upload("1", failed, at("11:00")), upload("2", done("/v/ace.mp4"), at("11:05"))] });
    expect(ended.finished.map((e) => e.key)).toEqual(["2"]);
    expect(ended.failed).toBe(0);
    const again = join({ queue: [upload("1", failed, at("11:00")), upload("2", { kind: "queued" })] });
    expect(again).toMatchObject({ finished: [], waiting: 1, failed: 0 });
  });
});
