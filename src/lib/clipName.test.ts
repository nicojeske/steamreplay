import { describe, expect, it } from "vitest";
import { ORIGINAL_OPTS } from "../bindings";
import type { ExportedClip_Serialize as ExportedClip, RecentEntry_Serialize as RecentEntry, Segment } from "../bindings";
import type { Job, JobStatus } from "../state/exports";
import { clippedBy, recordingClips } from "./clipped";
import { clipName } from "./clipName";
import { laneMarks } from "./exportMarks";
import { joinJobs } from "./jobList";

const segments: Segment[] = [
  { startS: 192, endS: 200 },
  { startS: 210, endS: 220.4 },
];
const PATH = "/clips/Goblin Tunnels_2026-12-24_21-03-12.mp4";

const logged = (over: Partial<ExportedClip> = {}): ExportedClip => ({
  path: PATH,
  name: null,
  gameName: "Goblin Tunnels",
  inS: 192,
  outS: 220.4,
  segments,
  mode: "fast",
  sizeBytes: 1000,
  finishedAt: "2026-12-24T21:10:00+01:00",
  hasTracks: false,
  removedFromRecent: false,
  ...over,
});

const meta = (title: string | null) => ({ title, gameId: null, tagIds: [], folder: null });
const exporting: JobStatus = { kind: "running", phase: "export", fraction: 0.4 };

const job = (status: JobStatus, over: Partial<Job> = {}, name: string | null = null): Job => ({
  jobId: "j1",
  gameName: "Goblin Tunnels",
  export: { sessionId: "rec", offsetS: 0, segments, name, dir: null, opts: ORIGINAL_OPTS, preset: "original", hasTracks: false },
  path: null,
  upload: null,
  defaultTitle: "Goblin Tunnels, Dec 24",
  label: "Original quality",
  status,
  ...over,
});
/** Sends the logged file, as "Upload" on a finished clip does. */
const uploading = (title: string | null, status: JobStatus = { kind: "running", phase: "upload", fraction: 0.2 }) =>
  job(status, { export: null, path: PATH, clip: { recording: "rec", offsetS: 0, segments }, upload: meta(title) });

describe("a clip is called", () => {
  it("by the title it was uploaded with, before the name of its export", () => {
    expect(clipName({ logged: logged({ uploadTitle: "Party time", name: "party" }) })).toBe("Party time");
  });

  it("by the title it is being uploaded with, before an earlier one", () => {
    expect(clipName({ job: job(exporting, { upload: meta("Party time") }, "party") })).toBe("Party time");
    expect(clipName({ job: uploading("Party time"), logged: logged({ uploadTitle: "Old", name: "party" }) })).toBe("Party time");
  });

  it("by the name typed for the export", () => {
    expect(clipName({ logged: logged({ name: "party" }) })).toBe("party");
    expect(clipName({ job: job(exporting, { upload: meta(null) }, "party") })).toBe("party");
  });

  it("by its range from the first segment to the last, with the game where asked for", () => {
    expect(clipName({ logged: logged() })).toBe("3:12–3:40");
    expect(clipName({ job: job({ kind: "queued" }) })).toBe("3:12–3:40");
    expect(clipName({ logged: logged() }, { withGame: true })).toBe("3:12–3:40 · Goblin Tunnels");
    expect(clipName({ logged: logged({ gameName: "" }) }, { withGame: true })).toBe("3:12–3:40");
  });

  it("without the game while it has a title or name", () => {
    expect(clipName({ logged: logged({ name: "party" }) }, { withGame: true })).toBe("party");
  });

  it("by its file only when the range isn't known", () => {
    expect(clipName({ job: job({ kind: "queued" }, { export: null, path: PATH, clip: null }) }, { withGame: true })).toBe("Goblin Tunnels_2026-12-24_21-03-12.mp4");
  });

  it("by the range the file has, once that is known", () => {
    expect(clipName({ job: job(exporting), logged: logged({ segments: [{ startS: 190, endS: 221 }] }) })).toBe("3:10–3:41");
  });
});

describe("Jobs, the Exports track and Already clipped give the same name", () => {
  /** What each of the three calls the clip, without the game's name and "(in progress)". */
  const names = (clips: ExportedClip[], jobs: Job[]) => {
    const recent = clips.map((entry): RecentEntry => ({ recording: "rec", entry, exists: true }));
    const list = joinJobs({ queue: jobs, highlights: [], gags: [], failed: [], recent });
    return [
      [...list.active, ...list.finished].map((e) => e.title.replace(" · Goblin Tunnels", "")),
      laneMarks("rec", clips, jobs).map((m) => m.name),
      (clippedBy(segments, recordingClips("rec", { records: [], approvals: [], logged: clips, jobs })) ?? []).map((n) => n.replace(" (in progress)", "")),
    ];
  };
  const everywhere = (name: string) => [[name], [name], [name]];

  it("for a clip of an earlier session", () => {
    expect(names([logged({ uploadTitle: "Party time" })], [])).toEqual(everywhere("Party time"));
    expect(names([logged({ name: "party" })], [])).toEqual(everywhere("party"));
    expect(names([logged()], [])).toEqual(everywhere("3:12–3:40"));
  });

  it("for a job from its start through its upload to its end", () => {
    const upload = meta("Party time");
    expect(names([], [job({ kind: "queued" }, { upload })])).toEqual(everywhere("Party time"));
    expect(names([], [job(exporting, { upload })])).toEqual(everywhere("Party time"));
    expect(names([logged()], [job({ kind: "running", phase: "upload", fraction: 0, file: PATH }, { upload })])).toEqual(everywhere("Party time"));
    expect(names([logged()], [uploading("Party time")])).toEqual(everywhere("Party time"));
    // The Clip ledger is not read again yet.
    expect(names([logged()], [uploading("Party time", { kind: "done", path: PATH, result: null, upload: null })])).toEqual(everywhere("Party time"));
  });

  it("for a file uploaded again: by its latest job", () => {
    const failed = { ...uploading("First try", { kind: "failed", message: "refused", path: PATH }), jobId: "j0", endedAt: 5 };
    expect(names([logged()], [uploading("Party time"), failed])).toEqual(everywhere("Party time"));
    expect(names([logged()], [{ ...uploading("Party time", { kind: "cancelled", path: PATH }), endedAt: 9 }, failed])).toEqual(everywhere("Party time"));
  });
});
