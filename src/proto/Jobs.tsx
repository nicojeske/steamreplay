// PROTOTYPE (#141), throwaway. The Jobs panel and status bar as decided in #139, on made-up jobs (plus the real exports).
import { useMemo } from "react";
import { CircleAlert, CircleCheck, Clock, Cloud, Copy, ExternalLink, FolderOpen, Laugh, ListChecks, RotateCcw, Sparkles, Trash2, Upload, X } from "lucide-react";
import { create } from "zustand";
import { JobRow } from "../components/exports/JobRow";
import { useProto } from "../components/editor/proto/state";
import { Button, IconButton } from "../components/ui/Button";
import { ProgressBar, Spinner } from "../components/ui/misc";
import { isActive, useExports } from "../state/exports";
import { useConnectedServer, useFireshare } from "../state/fireshare";
import { useClipEditor } from "../state/clipEditor";
import { useReviewStates } from "../state/reviewStates";
import { openQueueEntry } from "../state/reviewQueue";
import { queueOf } from "../lib/reviewState";
import { openFakeUpload } from "./dialogs/fakeUpload";
import { openJobs, openMoments, setLayoutState, useLayout } from "./state";

type FakeJob = { id: string; state: "running" | "queued" | "failed" | "done"; title: string; meta: string; error?: string; shared?: boolean; review?: boolean };
const useFakeJobs = create<{ jobs: FakeJob[] }>(() => ({
  jobs: [
    { id: "1", state: "running", title: "Sword trade", meta: "Export · Original quality" },
    { id: "2", state: "queued", title: "Boss dies to a chicken", meta: "Highlight · save and upload" },
    { id: "3", state: "queued", title: "The goblin's hat", meta: "Gag video · 3 clips" },
    { id: "4", state: "failed", title: "Bridge holds with one plank", meta: "Highlight · upload", error: "Fireshare is not reachable." },
    { id: "5", state: "done", title: "Finale.mp4", meta: "54.0 s · 61 MB · today 14:02", shared: true, review: true },
    { id: "6", state: "done", title: "Chess club.mp4", meta: "48.0 s · 9.8 MB · today 13:47", shared: true },
    { id: "7", state: "done", title: "The door.mp4", meta: "45.0 s · 52 MB · yesterday" },
    { id: "8", state: "done", title: "Goblin hat.mp4", meta: "27.0 s · 31 MB · yesterday", shared: true },
    { id: "9", state: "done", title: "Kart Chaos 3 – 16 Dec 2026, 20.11.mp4", meta: "12.4 s · 14 MB · 16 Dec" },
  ],
}));
const drop = (id: string) => useFakeJobs.setState((s) => ({ jobs: s.jobs.filter((j) => j.id !== id) }));
const retry = (id: string) => useFakeJobs.setState((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? { ...j, state: "queued", error: undefined } : j)) }));

export const REVIEW_COUNT = 4;

export function useJobCounts() {
  const fake = useFakeJobs((s) => s.jobs);
  const real = useExports((s) => s.jobs);
  return {
    active: fake.filter((j) => j.state === "running" || j.state === "queued").length + real.filter(isActive).length,
    failed: fake.filter((j) => j.state === "failed").length + real.filter((j) => j.status.kind === "failed").length,
    running: fake.find((j) => j.state === "running"),
  };
}

function Row({ j }: { j: FakeJob }) {
  const progress = useProto((s) => s.progress);
  return (
    <li className={`job job-${j.state}`}>
      <span className="job-icon" aria-hidden>
        {j.state === "queued" && <Clock size={15} />}
        {j.state === "running" && <Spinner size={15} />}
        {j.state === "done" && <CircleCheck size={15} />}
        {j.state === "failed" && <CircleAlert size={15} />}
      </span>
      <div className="job-main">
        <div className="job-title"><span className="truncate" title={j.title}>{j.title}</span></div>
        <div className="job-meta muted">{j.meta}{j.state === "queued" && " · waiting"}{j.shared && " · on Fireshare"}</div>
        {j.state === "running" && <ProgressBar value={progress} label="Progress" />}
        {j.error && <div className="job-error danger">{j.error}</div>}
      </div>
      <span className="pl-job-actions">
        {j.state === "failed" && <IconButton label="Retry" size="sm" icon={<RotateCcw size={14} />} onClick={() => retry(j.id)} />}
        {j.state === "done" && <><IconButton label={j.shared ? "Open on Fireshare" : "Upload"} size="sm" icon={j.shared ? <ExternalLink size={14} /> : <Upload size={14} />} onClick={() => !j.shared && openFakeUpload(j.title.replace(/\.mp4$/, ""), false)} /><IconButton label="Show in folder" size="sm" icon={<FolderOpen size={14} />} /><IconButton label="Copy file" size="sm" icon={<Copy size={14} />} /></>}
        <IconButton label={j.state === "running" || j.state === "queued" ? "Cancel" : "Remove from the list"} size="sm" icon={<X size={14} />} onClick={() => drop(j.id)} />
      </span>
    </li>
  );
}

export function JobsList() {
  const fake = useFakeJobs((s) => s.jobs);
  const real = [...useExports((s) => s.jobs)].reverse();
  const going = fake.filter((j) => j.state === "running" || j.state === "queued");
  const ended = fake.filter((j) => j.state === "failed" || j.state === "done");
  const clear = () => {
    useFakeJobs.setState({ jobs: going });
    useExports.getState().clearFinished();
  };
  return (
    <div className="pl-jobs">
      <ul className="job-list">
        {real.filter(isActive).map((j) => <JobRow key={j.jobId} job={j} showGame />)}
        {going.map((j) => <Row key={j.id} j={j} />)}
        {going.length === 0 && !real.some(isActive) && <li className="pl-none muted">Nothing is running.</li>}
      </ul>
      <div className="pl-subhead"><span>Finished</span><span className="spacer" /><Button size="sm" variant="ghost" icon={<Trash2 size={13} />} onClick={clear}>Clear finished</Button></div>
      <ul className="job-list">
        {real.filter((j) => !isActive(j)).map((j) => <JobRow key={j.jobId} job={j} showGame />)}
        {ended.map((j) => <Row key={j.id} j={j} />)}
        {ended.length === 0 && <li className="pl-none muted">Nothing has finished yet.</li>}
      </ul>
    </div>
  );
}

export function useReviewQueue() {
  const server = useConnectedServer();
  const states = useReviewStates((s) => s.states);
  const uploads = useReviewStates((s) => s.uploads);
  return { ...useMemo(() => queueOf(uploads, states, server), [uploads, states, server]), states };
}

/** The real "To review" list. */
export function ReviewList() {
  const { awaiting, failed, states } = useReviewQueue();
  const open = useClipEditor((s) => s.entry);
  // A clip marked reviewed leaves the queue; while it is open it stays in sight.
  const rows = open && !awaiting.some((e) => e.videoId === open.videoId) ? [open, ...awaiting] : awaiting;
  return (
    <div className="pl-jobs">
      <div className="pl-subhead">Awaiting review</div>
      <ul className="pl-review">
        {rows.map((e) => {
          const s = states.get(e.videoId);
          return (
            <li key={e.videoId}>
              <button type="button" className={open?.videoId === e.videoId ? "is-on" : ""} title={e.title} onMouseDown={(ev) => ev.preventDefault()} onClick={() => openQueueEntry(e)}>
                {s?.reviewState === "reviewed" ? <CircleCheck size={14} className="pl-ok" /> : <ListChecks size={14} />}
                <span className="truncate">{e.title}</span>
                {s?.hasCorrection && s.reviewState !== "reviewed" && <span className="faint">started</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {failed.length > 0 && <div className="pl-subhead">Transcription failed</div>}
      <ul className="pl-review">{failed.map((e) => <li key={e.videoId}><button type="button"><CircleAlert size={14} /><span className="truncate">{e.title}</span><ExternalLink size={13} /></button></li>)}</ul>
    </div>
  );
}

export function StatusBar() {
  const progress = useProto((s) => s.progress);
  const finding = useProto((s) => s.finding);
  const connected = useFireshare((s) => !!s.config?.url && s.config.hasToken);
  const { active, failed, running } = useJobCounts();
  return (
    <footer className="pl-status">
      <button type="button" onClick={() => useFireshare.getState().openSettings()}>
        <Cloud size={13} className={connected ? "pl-ok" : "faint"} /> Fireshare {connected ? "connected" : "not connected"}
      </button>
      {finding && <button type="button" onClick={openMoments}><Laugh size={13} /> Finding laughs 42 %</button>}
      <span className="spacer" />
      {failed > 0 && <button type="button" className="danger" onClick={() => openJobs("jobs")}><CircleAlert size={13} /> {failed} failed</button>}
      {active > 0 && (
        <button type="button" onClick={() => openJobs("jobs")}>
          {running && <><Spinner size={12} /> <span className="truncate">{running.title}</span> <span className="num pl-pct">{Math.round(progress * 100)} %</span><i className="pl-mini"><b style={{ width: `${progress * 100}%` }} /></i></>}
          {active - (running ? 1 : 0) > 0 && <span className="muted">{active - (running ? 1 : 0)} waiting</span>}
        </button>
      )}
    </footer>
  );
}

export const JobsTabs = ({ value }: { value: "jobs" | "review" }) => {
  const { active } = useJobCounts();
  const { awaiting } = useReviewQueue();
  const set = (jobsTab: "jobs" | "review") => setLayoutState({ jobsTab });
  return (
    <>
      <PanelTab on={value === "jobs"} onClick={() => set("jobs")} count={active}>Jobs</PanelTab>
      <PanelTab on={value === "review"} onClick={() => set("review")} count={awaiting.length}>To review</PanelTab>
    </>
  );
};

export function PanelTab({ on, onClick, count, dot, children }: { on: boolean; onClick: () => void; count?: number; dot?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" role="tab" aria-selected={on} className={`pl-tab ${on ? "is-on" : ""}`} onMouseDown={(e) => e.preventDefault()} onClick={onClick}>
      {children}
      {!!count && <span className="pl-count num">{count}</span>}
      {dot && <span className="tab-dot" />}
    </button>
  );
}

export function useOpenLayoutJobs() {
  return useLayout((s) => (s.jobsTab === "jobs" ? <JobsList /> : <ReviewList />));
}
export const HighlightIcon = Sparkles;
