// PROTOTYPE (#141), throwaway. Three layouts of the main window, switchable via `?layout=` and the yellow bar.
//   A  Like the reference: Library over Jobs, player over timeline, one full-height panel with tabs, a rail at each edge.
//   B  No top bar, one rail; Highlights and Export both always in sight; the timeline runs under the library.
//   C  The library is a flyout; Highlights have a full-height column; Export is a strip under the video.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, Info, Keyboard, Laugh, Library as LibraryIcon, ListTodo, MousePointerClick, PanelRight, RefreshCw, Scissors, Settings, Sparkles, VideoOff, X } from "lucide-react";
import type { PreviewInfo, SessionDetail, SessionSummary } from "../bindings";
import { ClipEditor } from "../components/clipEditor/ClipEditor";
import { Player } from "../components/editor/Player";
import { useProtoAnalysis } from "../components/editor/proto/state";
import { TimelinePanel } from "../components/editor/TimelinePanel";
import { useAnalysis, type Analysis } from "../components/editor/useAnalysis";
import { ExportTab } from "../components/inspector/ExportTab";
import { HighlightsTab } from "../components/inspector/HighlightsTab";
import { InfoTab } from "../components/inspector/InfoTab";
import { MomentsTab } from "../components/inspector/MomentsTab";
import { Library } from "../components/library/Library";
import { Button, IconButton } from "../components/ui/Button";
import { EmptyState, Spinner } from "../components/ui/misc";
import { Splitter } from "../components/ui/Splitter";
import { formatDuration, formatRelativeDate } from "../lib/format";
import { dialogOpen, useShortcut } from "../lib/shortcuts";
import { useClipEditor } from "../state/clipEditor";
import { useLoadExportedClips } from "../state/exportedClips";
import { useHighlights, useLoadHighlights } from "../state/highlights";
import { isConfigured, useFireshare } from "../state/fireshare";
import { useUi, type InspectorTab } from "../state/ui";
import { useView } from "../state/view";
import { JobsList, JobsTabs, PanelTab, REVIEW_COUNT, ReviewList, StatusBar, useJobCounts } from "./Jobs";
import { setLayoutState, useLayout } from "./state";
import { ClipWorkspace } from "./clip/ClipWorkspace";
import { Glow } from "./look/Glow";
import { WindowButtons } from "./WindowButtons";
import { inTop, leftLit, pickLeft, pickRight, setSmall, useFit, type Fit } from "./small/fit";
import { UploadForm } from "../components/fireshare/UploadDialog";
import { usePlaces } from "./dialogs/state";
import "./layout.css";

export type ShellProps = {
  sessions: SessionSummary[] | null;
  selectedId: string | null;
  detail: SessionDetail | null;
  loading: boolean;
  onSelect: (id: string) => void;
  onRefresh: () => void;
  onSettings: () => void;
  onShortcuts: () => void;
};

export function Shell(p: ShellProps) {
  const layout = useLayout((s) => s.layout);
  const rows = useLayout((s) => s.rows);
  const clip = useClipEditor((s) => s.entry);
  const desk = layout === "D" && clip;
  return (
    <div className={`pl pl-${layout} pl-rows-${rows}`}>
      <Glow />
      {desk && <ClipWorkspace key={clip.videoId} p={p} entry={clip} />}
      {layout === "D" && !desk && <LayoutD {...p} />}
      {layout === "A" && <LayoutA {...p} />}
      {layout === "B" && <LayoutB {...p} />}
      {layout === "C" && <LayoutC {...p} />}
      <StatusBar />
    </div>
  );
}

// --- pieces -------------------------------------------------------------------------------------

export function Panel({ tabs, title, actions, children, className = "", style, ...rest }: { tabs?: ReactNode; title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; style?: React.CSSProperties; onPointerDown?: () => void }) {
  return (
    <section className={`pl-panel ${className}`} style={style} {...rest}>
      {(tabs || title) && (
        <header className="pl-head">
          {tabs && <div role="tablist" className="pl-tabs">{tabs}</div>}
          {title && <span className="pl-title truncate">{title}</span>}
          <span className="spacer" />
          {actions}
        </header>
      )}
      <div className="pl-body">{children}</div>
    </section>
  );
}

export function RailButton({ label, icon, on, badge, warn, onClick, side = "right" }: { label: string; icon: ReactNode; on?: boolean; badge?: number; warn?: boolean; onClick: () => void; side?: "left" | "right" }) {
  return (
    <span className="pl-rail-item">
      <IconButton label={label} tooltipSide={side} icon={icon} active={on} onClick={onClick} />
      {!!badge && <span className={`pl-badge num ${warn ? "is-warn" : ""}`}>{badge}</span>}
    </span>
  );
}

export function Title({ s }: { s: SessionSummary | undefined }) {
  if (!s) return <span className="muted">No recording open</span>;
  return (
    <span className="pl-rec truncate">
      <strong>{s.gameName}</strong> <span className="muted">{formatRelativeDate(s.startedAt)}</span> <span className="muted num">{formatDuration(s.durationS)}</span>
    </span>
  );
}

export function AppButtons({ p, side }: { p: ShellProps; side: "bottom" | "right" }) {
  return (
    <>
      <IconButton label="Keyboard shortcuts" shortcut="shortcuts" tooltipSide={side} icon={<Keyboard size={17} />} onClick={p.onShortcuts} />
      <IconButton label="Settings" shortcut="settings" tooltipSide={side} icon={<Settings size={17} />} onClick={p.onSettings} />
    </>
  );
}

export const Refresh = ({ p }: { p: ShellProps }) => (
  <IconButton label="Refresh the recordings" size="sm" tooltipSide="bottom" icon={<RefreshCw size={14} className={p.loading ? "spin" : undefined} />} disabled={p.loading} onClick={p.onRefresh} />
);

/** What stands in the middle while no recording is open: nothing picked, loading, or a clip's editor. */
function Middle({ p }: { p: ShellProps }) {
  const clip = useClipEditor((s) => s.entry);
  if (clip) return <section className="pl-panel pl-clip"><ClipEditor key={clip.videoId} entry={clip} /></section>;
  return (
    <section className="pl-panel pl-clip">
      {p.selectedId ? <div className="center-fill"><Spinner size={22} /></div> : <EmptyState icon={<MousePointerClick size={30} />} title="Pick a recording"><p className="muted">Choose a recording or clip in the library.</p></EmptyState>}
    </section>
  );
}

type Rec = { detail: SessionDetail; analysis: Analysis; media: boolean; preview: PreviewInfo | null; player: ReactNode };
/** What the recording's panels share. The caller is keyed by the recording. */
function useRecording(detail: SessionDetail): Rec {
  const media = detail.summary.durationS > 0;
  const analysis = useProtoAnalysis(useAnalysis(detail), detail.summary.durationS);
  useLoadHighlights(detail.summary.id);
  useLoadExportedClips(detail.summary.id);
  const [preview, setPreview] = useState<PreviewInfo | null>(null);
  const player = media ? <Player id={detail.summary.id} onInfo={setPreview} /> : <EmptyState icon={<VideoOff size={28} />} title="This recording is empty"><p className="muted">Info shows what is left.</p></EmptyState>;
  return { detail, analysis, media, preview, player };
}

const useSelected = () => useView((s) => s.inS !== null);
const useShownHighlights = () => useHighlights((s) => (s.state.kind === "ready" ? s.state.listing.counts.suggested : 0));
const setTab = (inspectorTab: InspectorTab) => useUi.getState().set({ inspectorTab });

/** Moments stays mounted, as its keys work from anywhere. */
const Keep = ({ on, children }: { on: boolean; children: ReactNode }) => <div className="pl-scroll" hidden={!on}>{children}</div>;

const timelineMax = () => Math.round(window.innerHeight * 0.55);
function TimelineSplit() {
  const h = useLayout((s) => s.timelineH);
  return <Splitter axis="y" invert label="Resize the timeline" value={h} min={170} max={timelineMax()} onChange={(timelineH) => setLayoutState({ timelineH })} />;
}
function Timeline({ r }: { r: Rec }) {
  const h = useLayout((s) => s.timelineH);
  return <section className="pl-panel pl-timeline" style={{ height: h }}><TimelinePanel detail={r.detail} analysis={r.analysis} /></section>;
}

// --- A ------------------------------------------------------------------------------------------

function LayoutA(p: ShellProps) {
  const s = useLayout();
  const clip = useClipEditor((c) => c.entry);
  const { active, failed } = useJobCounts();
  const tab = useUi((u) => u.inspectorTab);
  const pending = useShownHighlights();
  useShortcut("library", () => setLayoutState({ aLibrary: !useLayout.getState().aLibrary }));
  const pick = (t: InspectorTab) => {
    if (s.aRight && tab === t) return setLayoutState({ aRight: false });
    setTab(t);
    setLayoutState({ aRight: true });
  };
  const on = (t: InspectorTab) => s.aRight && tab === t;
  return (
    <>
      <header className="pl-top" data-tauri-drag-region="deep">
        <img src="/icon.svg" alt="" width={20} height={20} />
        <strong>SteamReplay</strong>
        <span className="pl-top-mid"><Title s={p.detail?.summary} /></span>
        <AppButtons p={p} side="bottom" />
        <WindowButtons />
      </header>
      <div className="pl-row">
        <nav className="pl-rail">
          <RailButton label="Library" icon={<LibraryIcon size={18} />} on={s.aLibrary} onClick={() => setLayoutState({ aLibrary: !s.aLibrary })} />
          <RailButton label="Jobs" icon={<ListTodo size={18} />} on={s.aJobs} badge={failed || active} warn={failed > 0} onClick={() => setLayoutState({ aJobs: !s.aJobs })} />
        </nav>
        {(s.aLibrary || s.aJobs) && (
          <>
            <div className="pl-col" style={{ width: s.left }}>
              {s.aLibrary && <Panel title="Library" actions={<Refresh p={p} />} className="is-grow"><Library sessions={p.sessions} selectedId={p.selectedId} onSelect={p.onSelect} /></Panel>}
              {s.aLibrary && s.aJobs && <Splitter axis="y" invert label="Resize Jobs" value={s.jobsH} min={120} max={560} onChange={(jobsH) => setLayoutState({ jobsH })} />}
              {s.aJobs && <Panel tabs={<JobsTabs value={s.jobsTab} />} className={s.aLibrary ? "" : "is-grow"} style={s.aLibrary ? { height: s.jobsH } : undefined}>{s.jobsTab === "jobs" ? <JobsList /> : <ReviewList />}</Panel>}
            </div>
            <Splitter axis="x" label="Resize the library" value={s.left} min={220} max={420} onChange={(left) => setLayoutState({ left })} />
          </>
        )}
        {p.detail && !clip ? <RecordingA key={p.detail.summary.id} detail={p.detail} /> : <Middle p={p} />}
        {p.detail && !clip && (
          <nav className="pl-rail">
            <RailButton side="left" label="Highlights" icon={<Sparkles size={18} />} on={on("highlights")} badge={pending} onClick={() => pick("highlights")} />
            <RailButton side="left" label="Moments" icon={<Laugh size={18} />} on={on("moments")} onClick={() => pick("moments")} />
            <RailButton side="left" label="Export" icon={<Scissors size={18} />} on={on("export")} onClick={() => pick("export")} />
            <RailButton side="left" label="Info" icon={<Info size={18} />} on={on("info")} onClick={() => pick("info")} />
          </nav>
        )}
      </div>
    </>
  );
}

function RecordingA({ detail }: { detail: SessionDetail }) {
  const r = useRecording(detail);
  const s = useLayout();
  const stored = useUi((u) => u.inspectorTab);
  const tab = r.media ? stored : "info";
  const selected = useSelected();
  return (
    <>
      <div className="pl-col is-center">
        <section className="pl-panel is-grow pl-player">{r.player}</section>
        {r.media && <><TimelineSplit /><Timeline r={r} /></>}
      </div>
      {s.aRight && <Splitter axis="x" invert label="Resize the right panel" value={s.right} min={300} max={560} onChange={(right) => setLayoutState({ right })} />}
      <div className="pl-col" style={{ width: s.right }} hidden={!s.aRight}>
        <Panel
          className="is-grow"
          tabs={
            <>
              <PanelTab on={tab === "highlights"} onClick={() => setTab("highlights")}>Highlights</PanelTab>
              <PanelTab on={tab === "moments"} onClick={() => setTab("moments")}>Moments</PanelTab>
              <PanelTab on={tab === "export"} onClick={() => setTab("export")} dot={selected}>Export</PanelTab>
              <PanelTab on={tab === "info"} onClick={() => setTab("info")}>Info</PanelTab>
            </>
          }
        >
          {r.media && tab === "highlights" && <div className="pl-scroll"><HighlightsTab detail={detail} /></div>}
          {r.media && <Keep on={tab === "moments"}><MomentsTab detail={detail} analysis={r.analysis} /></Keep>}
          {r.media && <Keep on={tab === "export"}><ExportTab detail={detail} form="cards" /></Keep>}
          <Keep on={tab === "info"}><InfoTab detail={detail} preview={r.preview} /></Keep>
        </Panel>
      </div>
    </>
  );
}

// --- D, in every window size (#149) -------------------------------------------------------------

/** Library and Jobs, docked at the left. */
export function LeftColumn({ p, f, selectedId }: { p: ShellProps; f: Fit; selectedId: string | null }) {
  const s = useLayout();
  const lib = s.aLibrary, jobs = s.aJobs;
  const libFolded = f.oneLeft && f.leftOpen !== "library";
  const jobsFolded = f.oneLeft && f.leftOpen !== "jobs";
  const onSelect = (id: string) => { p.onSelect(id); setSmall({ side: "right" }); };
  const unfold = (leftOpen: "library" | "jobs") => () => setSmall({ leftOpen });
  return (
    <div className="pl-col" style={{ width: f.L }}>
      {lib && <Panel title="Library" actions={libFolded ? <IconButton label="Unfold" size="sm" icon={<ChevronDown size={15} />} onClick={unfold("library")} /> : <Refresh p={p} />} className={libFolded ? "is-folded" : "is-grow"}><Library sessions={p.sessions} selectedId={selectedId} onSelect={onSelect} /></Panel>}
      {lib && jobs && (f.oneLeft ? <div className="pl-gap" /> : <Splitter axis="y" invert label="Resize Jobs" value={f.jobsH} min={90} max={560} onChange={(jobsH) => setLayoutState({ jobsH })} />)}
      {jobs && <Panel tabs={<span style={{ display: "contents" }} onClickCapture={jobsFolded ? unfold("jobs") : undefined}><JobsTabs value={s.jobsTab} /></span>} actions={jobsFolded && <IconButton label="Unfold" size="sm" icon={<ChevronUp size={15} />} onClick={unfold("jobs")} />} className={jobsFolded ? "is-folded" : lib && !f.oneLeft ? "" : "is-grow"} style={lib && !f.oneLeft ? { height: f.jobsH } : undefined}>{s.jobsTab === "jobs" ? <JobsList /> : <ReviewList />}</Panel>}
    </div>
  );
}

const closeFloat = () => setSmall({ float: null });
const FloatClose = () => <IconButton label="Close" shortcut="clearSelection" size="sm" icon={<X size={14} />} onClick={closeFloat} />;

/** B: closes on a click beside it, on Esc, and when a recording or clip is picked. */
export function Float({ side, children }: { side: "left" | "right"; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const t = e.target as Element;
      if (!ref.current?.contains(t) && !t.closest(".pl-rail, .popover, .modal, .modal-overlay, .toasts, .sm-switcher, [role=menu]")) closeFloat();
    };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !dialogOpen() && !document.querySelector(".dg-up:focus-within")) { closeFloat(); e.stopPropagation(); e.preventDefault(); } };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", esc, true);
    return () => { window.removeEventListener("pointerdown", down, true); window.removeEventListener("keydown", esc, true); };
  }, []);
  return <div ref={ref} className={`sm-float is-${side}`}>{children}</div>;
}
export function LeftFloat({ p, f, selectedId }: { p: ShellProps; f: Fit; selectedId: string | null }) {
  const jobsTab = useLayout((s) => s.jobsTab);
  if (!f.floatLeft) return null;
  return (
    <Float side="left">
      {f.float === "library"
        ? <Panel className="is-grow" title="Library" actions={<><Refresh p={p} /><FloatClose /></>}><Library sessions={p.sessions} selectedId={selectedId} onSelect={(id) => { p.onSelect(id); closeFloat(); }} /></Panel>
        : <Panel className="is-grow" tabs={<JobsTabs value={jobsTab} />} actions={<FloatClose />}>{jobsTab === "jobs" ? <JobsList /> : <ReviewList />}</Panel>}
    </Float>
  );
}
export function LeftRail({ f }: { f: Fit }) {
  const { active, failed } = useJobCounts();
  return (
    <nav className="pl-rail">
      <RailButton label="Library" icon={<LibraryIcon size={18} />} on={leftLit(f, "library")} onClick={() => pickLeft(f, "library")} />
      <RailButton label="Jobs" icon={<ListTodo size={18} />} on={leftLit(f, "jobs")} badge={failed || active} warn={failed > 0} onClick={() => pickLeft(f, "jobs")} />
    </nav>
  );
}

function LayoutD(p: ShellProps) {
  const f = useFit(!!p.detail, false);
  useShortcut("library", () => pickLeft(f, "library"));
  return (
    <>
      <header className="pl-top" data-tauri-drag-region="deep">
        <img src="/icon.svg" alt="" width={20} height={20} />
        <strong>SteamReplay</strong>
        <span className="pl-top-mid"><Title s={p.detail?.summary} /></span>
        <AppButtons p={p} side="bottom" />
        <WindowButtons />
      </header>
      <div className={`pl-row ${f.center < 700 ? "sm-tight" : ""}`}>
        <LeftRail f={f} />
        {f.left && <><LeftColumn p={p} f={f} selectedId={p.selectedId} /><Splitter axis="x" label="Resize the library" value={f.L} min={220} max={Math.min(420, f.L + Math.max(0, f.center - 560))} onChange={(left) => setLayoutState({ left })} /></>}
        {p.detail ? <RecordingD key={p.detail.summary.id} detail={p.detail} f={f} /> : <div className="pl-col is-center" style={{ marginRight: 6 }}><Middle p={p} /></div>}
        <LeftFloat p={p} f={f} selectedId={p.selectedId} />
        {p.detail && <RightRailD f={f} />}
      </div>
    </>
  );
}

function RightRailD({ f }: { f: Fit }) {
  const s = useLayout();
  const pending = useShownHighlights();
  const show = f.right || f.floatRight;
  const lit = f.floatRight
    ? { highlights: f.float === "highlights", moments: f.float === "moments", export: f.float === "export", info: f.float === "info" }
    : { highlights: show && !f.topFolded && s.bTop === "highlights", moments: show && !f.topFolded && s.bTop === "moments", export: show && !f.exportFolded && s.bBottom === "export", info: show && !f.exportFolded && s.bBottom === "info" };
  const item = (t: keyof typeof lit, label: string, icon: ReactNode, badge?: number) => <RailButton side="left" label={label} icon={icon} on={lit[t]} badge={badge} onClick={() => pickRight(f, t, lit[t])} />;
  return (
    <nav className="pl-rail">
      {item("highlights", "Highlights", <Sparkles size={18} />, pending)}
      {item("moments", "Moments", <Laugh size={18} />)}
      <hr />
      {item("export", "Export", <Scissors size={18} />)}
      {item("info", "Info", <Info size={18} />)}
    </nav>
  );
}

function RecordingD({ detail, f }: { detail: SessionDetail; f: Fit }) {
  const r = useRecording(detail);
  const s = useLayout();
  const pending = useShownHighlights();
  const selected = useSelected();
  const connected = useFireshare((c) => isConfigured(c.config));
  useOwnExport((t) => pickRight(f, t, false), s.bTop);
  // PROTOTYPE (#150): the upload form takes the Export panel's place until it is sent or cancelled.
  const request = useFireshare((c) => c.request);
  const inPanel = usePlaces((c) => c.upload === "panel");
  const upload = inPanel && r.media && f.right ? request : null;
  useEffect(() => { usePlaces.setState({ host: r.media && f.right }); return () => usePlaces.setState({ host: false }); }, [r.media, f.right]);
  const endUpload = useFireshare((c) => c.closeUpload);
  const bottom = r.media ? s.bBottom : "info";
  const folded = r.media && f.exportFolded && !f.floatRight && !upload;
  const top = !f.floatRight || inTop(f.float!);
  const low = !f.floatRight || !inTop(f.float!);
  const open = (bBottom: "export" | "info") => pickRight(f, bBottom, false);
  const openTop = (bTop: "highlights" | "moments") => { setLayoutState({ bTop }); setSmall({ rightOpen: "top" }); if (f.floatRight) setSmall({ float: bTop }); };
  const fold = () => {
    if (f.way === "C" && f.low) return setSmall({ rightOpen: folded ? "bottom" : "top" });
    if (f.crowded) return setSmall({ exportForced: folded });
    setLayoutState({ exportFolded: !folded });
  };
  const both = !f.floatRight && !folded && !f.topFolded;
  const right = (
    <>
      <Panel
        className={f.topFolded && !f.floatRight ? "is-folded" : "is-grow"}
        style={top ? undefined : { display: "none" }}
        actions={f.floatRight ? <FloatClose /> : f.topFolded && <IconButton label="Unfold" size="sm" icon={<ChevronDown size={15} />} onClick={() => setSmall({ rightOpen: "top" })} />}
        tabs={
          <>
            <PanelTab on={s.bTop === "highlights"} count={pending} onClick={() => openTop("highlights")}>Highlights</PanelTab>
            <PanelTab on={s.bTop === "moments"} onClick={() => openTop("moments")}>Moments</PanelTab>
          </>
        }
      >
        {s.bTop === "highlights" && <div className="pl-scroll"><HighlightsTab detail={detail} /></div>}
        <Keep on={s.bTop === "moments"}><MomentsTab detail={detail} analysis={r.analysis} /></Keep>
      </Panel>
      {!f.floatRight && (both ? <Splitter axis="y" invert label="Resize Export" value={f.exportH} min={150} max={560} onChange={(exportH) => setLayoutState({ exportH })} /> : <div className="pl-gap" />)}
      <Panel
        className={folded ? "is-folded" : both ? "" : "is-grow"}
        style={{ ...(low ? {} : { display: "none" }), ...(both ? { height: f.exportH } : {}) }}
        actions={
          <>
            {folded && <Button size="sm" variant="primary" disabled={!selected} onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "e", ctrlKey: true }))}>{connected ? "Export & upload" : "Export clip"}</Button>}
            {upload ? <IconButton label="Cancel the upload" size="sm" icon={<X size={14} />} onClick={endUpload} /> : f.floatRight ? <FloatClose /> : !(f.topFolded && f.way === "C") && <IconButton label={folded ? "Unfold" : "Fold: Highlights get the full height"} size="sm" icon={folded ? <ChevronUp size={15} /> : <ChevronDown size={15} />} onClick={fold} />}
          </>
        }
        tabs={upload ? <span className="dg-up-title">Upload to Fireshare</span> :
          <>
            <PanelTab on={bottom === "export" && !folded} dot={selected} onClick={() => open("export")}>Export</PanelTab>
            <PanelTab on={bottom === "info" && !folded} onClick={() => open("info")}>Info</PanelTab>
          </>
        }
      >
        {upload && <div className="dg-up" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); endUpload(); } else if (!e.ctrlKey) e.nativeEvent.stopImmediatePropagation(); }}><UploadForm key={upload.defaultTitle} request={upload} onDone={endUpload} /></div>}
        <Keep on={bottom === "export" && !upload}><ExportTab detail={detail} form="rows" uploadFirst /></Keep>
        <Keep on={bottom === "info" && !upload}><InfoTab detail={detail} preview={r.preview} /></Keep>
      </Panel>
    </>
  );
  return (
    <>
      <div className="pl-col is-center">
        <section className="pl-panel is-grow pl-player">{r.player}</section>
        <Splitter axis="y" invert label="Resize the timeline" value={f.timelineH} min={170} max={timelineMax()} onChange={(timelineH) => setLayoutState({ timelineH })} />
        <section className="pl-panel pl-timeline" style={{ height: f.timelineH }}><TimelinePanel detail={r.detail} analysis={r.analysis} /></section>
      </div>
      {f.right && <Splitter axis="x" invert label="Resize the right side" value={f.R - 16} min={284} max={Math.min(560, f.R - 16 + Math.max(0, f.center - 560))} onChange={(right) => setLayoutState({ right })} />}
      {f.floatRight ? <Float side="right">{right}</Float> : <div className="pl-col" style={{ width: f.R }} hidden={!f.right}>{right}</div>}
    </>
  );
}

// --- B ------------------------------------------------------------------------------------------

function LayoutB({ top, ...p }: ShellProps & { top?: boolean }) {
  const s = useLayout();
  const clip = useClipEditor((c) => c.entry);
  const { active, failed } = useJobCounts();
  const toggle = (t: "library" | "jobs") => top ? setLayoutState(t === "library" ? { aLibrary: !s.aLibrary } : { aJobs: !s.aJobs }) : setLayoutState({ bLeft: (t === "library" ? s.bLeft === "library" : s.bLeft === "jobs" || s.bLeft === "review") ? null : t });
  useShortcut("library", () => toggle("library"));
  const left = top ? s.aLibrary || s.aJobs : s.bLeft !== null;
  const open = p.detail && !clip;
  return (
    <>
    {top && (
      <header className="pl-top" data-tauri-drag-region="deep">
        <img src="/icon.svg" alt="" width={20} height={20} />
        <strong>SteamReplay</strong>
        <span className="pl-top-mid"><Title s={p.detail?.summary} /></span>
        <AppButtons p={p} side="bottom" />
        <WindowButtons />
      </header>
    )}
    <div className="pl-row">
      <nav className="pl-rail">
        {!top && <img src="/icon.svg" alt="SteamReplay" width={24} height={24} />}
        <RailButton label="Library" icon={<LibraryIcon size={18} />} on={top ? s.aLibrary : s.bLeft === "library"} onClick={() => toggle("library")} />
        <RailButton label="Jobs" icon={<ListTodo size={18} />} on={top ? s.aJobs : s.bLeft === "jobs" || s.bLeft === "review"} badge={failed || active} warn={failed > 0} onClick={() => toggle("jobs")} />
        <span className="spacer" />
        {!top && <AppButtons p={p} side="right" />}
      </nav>
      <div className={`pl-grid-b ${top ? "has-rail" : ""} ${top && s.leftFull ? "left-full" : ""} ${left ? "" : "no-left"} ${s.bRight && p.detail && !clip ? "" : "no-right"}`} style={{ "--l": `${s.left}px`, "--r": `${s.right + 16}px`, "--t": `${p.detail && !clip ? s.timelineH : 0}px` } as React.CSSProperties}>
        {top && left && (
          <>
            <div className="b-left pl-col">
              {s.aLibrary && <Panel title="Library" actions={<Refresh p={p} />} className="is-grow"><Library sessions={p.sessions} selectedId={p.selectedId} onSelect={p.onSelect} /></Panel>}
              {s.aLibrary && s.aJobs && <Splitter axis="y" invert label="Resize Jobs" value={s.jobsH} min={90} max={560} onChange={(jobsH) => setLayoutState({ jobsH })} />}
              {s.aJobs && <Panel tabs={<JobsTabs value={s.jobsTab} />} className={s.aLibrary ? "" : "is-grow"} style={s.aLibrary ? { height: s.jobsH } : undefined}>{s.jobsTab === "jobs" ? <JobsList /> : <ReviewList />}</Panel>}
            </div>
            <div className="b-sl"><Splitter axis="x" label="Resize the library" value={s.left} min={220} max={420} onChange={(left) => setLayoutState({ left })} /></div>
          </>
        )}
        {!top && s.bLeft && (
          <>
            <Panel
              className="b-left"
              tabs={
                <>
                  <PanelTab on={s.bLeft === "library"} onClick={() => setLayoutState({ bLeft: "library" })}>Library</PanelTab>
                  <PanelTab on={s.bLeft === "jobs"} count={active} onClick={() => setLayoutState({ bLeft: "jobs" })}>Jobs</PanelTab>
                  <PanelTab on={s.bLeft === "review"} count={REVIEW_COUNT} onClick={() => setLayoutState({ bLeft: "review" })}>To review</PanelTab>
                </>
              }
              actions={s.bLeft === "library" && <Refresh p={p} />}
            >
              {s.bLeft === "library" ? <Library sessions={p.sessions} selectedId={p.selectedId} onSelect={p.onSelect} /> : s.bLeft === "jobs" ? <JobsList /> : <ReviewList />}
            </Panel>
            <div className="b-sl"><Splitter axis="x" label="Resize the library" value={s.left} min={220} max={420} onChange={(left) => setLayoutState({ left })} /></div>
          </>
        )}
        {p.detail && !clip ? <RecordingB key={p.detail.summary.id} detail={p.detail} top={top} /> : <div className="b-player pl-col"><Middle p={p} /></div>}
      </div>
      {top && open && <RightRail />}
    </div>
    </>
  );
}

/** A lit icon closes the right side; any other opens its panel. */
function RightRail() {
  const s = useLayout();
  const pending = useShownHighlights();
  const lit = { highlights: s.bRight && s.bTop === "highlights", moments: s.bRight && s.bTop === "moments", export: s.bRight && !s.exportFolded && s.bBottom === "export", info: s.bRight && !s.exportFolded && s.bBottom === "info" };
  const pick = (t: keyof typeof lit) => {
    if (lit[t]) setLayoutState({ bRight: false });
    else if (t === "highlights" || t === "moments") setLayoutState({ bRight: true, bTop: t });
    else setLayoutState({ bRight: true, bBottom: t, exportFolded: false });
  };
  return (
    <nav className="pl-rail">
      <RailButton side="left" label="Highlights" icon={<Sparkles size={18} />} on={lit.highlights} badge={pending} onClick={() => pick("highlights")} />
      <RailButton side="left" label="Moments" icon={<Laugh size={18} />} on={lit.moments} onClick={() => pick("moments")} />
      <hr />
      <RailButton side="left" label="Export" icon={<Scissors size={18} />} on={lit.export} onClick={() => pick("export")} />
      <RailButton side="left" label="Info" icon={<Info size={18} />} on={lit.info} onClick={() => pick("info")} />
    </nav>
  );
}

/** The Export key shows the Export form, which here has a place of its own; N, P, A and X keep their list. */
function useOwnExport(show: (t: "export" | "info") => void, list: "highlights" | "moments") {
  const tab = useUi((u) => u.inspectorTab);
  const showRef = useRef(show);
  useEffect(() => {
    showRef.current = show;
  });
  useEffect(() => {
    if (tab === "export" || tab === "info") {
      showRef.current(tab);
      setTab(list);
    } else if (tab !== list) setTab(list);
  }, [tab, list]);
}

function RecordingB({ detail, top }: { detail: SessionDetail; top?: boolean }) {
  const r = useRecording(detail);
  const s = useLayout();
  const pending = useShownHighlights();
  const selected = useSelected();
  useOwnExport((bBottom) => setLayoutState({ bRight: true, bBottom }), s.bTop);
  const bottom = r.media ? s.bBottom : "info";
  const connected = useFireshare((f) => isConfigured(f.config));
  const folded = !!top && r.media && s.exportFolded;
  const open = (bBottom: "export" | "info") => setLayoutState({ bBottom, exportFolded: false });
  return (
    <>
      <Panel className="b-player pl-player" title={top ? undefined : <Title s={detail.summary} />} actions={<IconButton label={s.bRight ? "Hide the right side" : "Show the right side"} size="sm" tooltipSide="bottom" icon={<PanelRight size={16} />} active={s.bRight} onClick={() => setLayoutState({ bRight: !s.bRight })} />}>{r.player}</Panel>
      {r.media && <div className="b-st"><TimelineSplit /></div>}
      {r.media && <div className="b-timeline"><Timeline r={r} /></div>}
      {s.bRight && <div className="b-sr"><Splitter axis="x" invert label="Resize the right side" value={s.right} min={300} max={560} onChange={(right) => setLayoutState({ right })} /></div>}
      <div className="b-right pl-col" hidden={!s.bRight}>
        {r.media && (
          <>
            <Panel
              className="is-grow"
              tabs={
                <>
                  <PanelTab on={s.bTop === "highlights"} count={pending} onClick={() => setLayoutState({ bTop: "highlights" })}>Highlights</PanelTab>
                  <PanelTab on={s.bTop === "moments"} onClick={() => setLayoutState({ bTop: "moments" })}>Moments</PanelTab>
                </>
              }
            >
              {s.bTop === "highlights" && <div className="pl-scroll"><HighlightsTab detail={detail} /></div>}
              <Keep on={s.bTop === "moments"}><MomentsTab detail={detail} analysis={r.analysis} /></Keep>
            </Panel>
            {folded ? <div className="pl-gap" /> : <Splitter axis="y" invert label="Resize Export" value={s.exportH} min={180} max={560} onChange={(exportH) => setLayoutState({ exportH })} />}
          </>
        )}
        <Panel
          className={`${r.media ? "" : "is-grow"} ${folded ? "is-folded" : ""}`}
          style={r.media ? { height: folded ? 32 : s.exportH } : undefined}
          actions={top && r.media && (
            <>
              {folded && <Button size="sm" variant="primary" disabled={!selected} onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "e", ctrlKey: true }))}>{connected ? "Export & upload" : "Export clip"}</Button>}
              <IconButton label={folded ? "Unfold" : "Fold: Highlights get the full height"} size="sm" icon={folded ? <ChevronUp size={15} /> : <ChevronDown size={15} />} onClick={() => setLayoutState({ exportFolded: !folded })} />
            </>
          )}
          tabs={
            <>
              {r.media && <PanelTab on={bottom === "export" && !folded} dot={selected} onClick={() => open("export")}>Export</PanelTab>}
              <PanelTab on={bottom === "info" && !folded} onClick={() => open("info")}>Info</PanelTab>
            </>
          }
        >
          {r.media && <Keep on={bottom === "export"}><ExportTab detail={detail} form="rows" uploadFirst={top} /></Keep>}
          <Keep on={bottom === "info"}><InfoTab detail={detail} preview={r.preview} /></Keep>
        </Panel>
      </div>
    </>
  );
}

// --- C ------------------------------------------------------------------------------------------

function LayoutC(p: ShellProps) {
  const s = useLayout();
  const clip = useClipEditor((c) => c.entry);
  const { active, failed } = useJobCounts();
  const pending = useShownHighlights();
  const start = !p.selectedId && !clip;
  useShortcut("library", () => setLayoutState({ cLibrary: !useLayout.getState().cLibrary }));
  const side = (t: "moments" | "info" | "jobs") => {
    setLayoutState({ cSide: s.cSide === t ? null : t });
    if (t !== "jobs") setTab(t === "moments" && s.cSide !== t ? "moments" : "highlights");
  };
  const lib = <Library sessions={p.sessions} selectedId={p.selectedId} onSelect={(id) => { p.onSelect(id); setLayoutState({ cLibrary: false }); }} />;
  return (
    <>
      <header className="pl-top" data-tauri-drag-region="deep">
        <img src="/icon.svg" alt="" width={20} height={20} />
        <button type="button" className={`pl-open ${s.cLibrary ? "is-on" : ""}`} onMouseDown={(e) => e.preventDefault()} onClick={() => setLayoutState({ cLibrary: !s.cLibrary })} title="Recordings (Ctrl+B)">
          <LibraryIcon size={15} />
          {start ? <span>Recordings</span> : <Title s={p.detail?.summary} />}
          <ChevronDown size={14} />
        </button>
        <span className="spacer" />
        <AppButtons p={p} side="bottom" />
        <WindowButtons />
      </header>
      <div className="pl-row">
        {!start && (
          <nav className="pl-rail">
            <RailButton label="Highlights" icon={<Sparkles size={18} />} on={s.cHighlights} badge={pending} onClick={() => setLayoutState({ cHighlights: !s.cHighlights })} />
          </nav>
        )}
        {start ? (
          <Panel title="Recordings" actions={<Refresh p={p} />} className="pl-clip pl-startgrid">{lib}</Panel>
        ) : p.detail && !clip ? (
          <RecordingC key={p.detail.summary.id} detail={p.detail} />
        ) : (
          <Middle p={p} />
        )}
        {s.cSide === "jobs" && (
          <>
            <Splitter axis="x" invert label="Resize the side panel" value={s.sideW} min={260} max={480} onChange={(sideW) => setLayoutState({ sideW })} />
            <div className="pl-col" style={{ width: s.sideW }}>
              <Panel className="is-grow" tabs={<JobsTabs value={s.jobsTab} />} actions={<IconButton label="Close" size="sm" icon={<X size={14} />} onClick={() => setLayoutState({ cSide: null })} />}>{s.jobsTab === "jobs" ? <JobsList /> : <ReviewList />}</Panel>
            </div>
          </>
        )}
        <nav className="pl-rail">
          {!start && !clip && <RailButton side="left" label="Moments" icon={<Laugh size={18} />} on={s.cSide === "moments"} onClick={() => side("moments")} />}
          {!start && !clip && <RailButton side="left" label="Info" icon={<Info size={18} />} on={s.cSide === "info"} onClick={() => side("info")} />}
          <RailButton side="left" label="Jobs" icon={<ListTodo size={18} />} on={s.cSide === "jobs"} badge={failed || active} warn={failed > 0} onClick={() => side("jobs")} />
        </nav>
        {s.cLibrary && !start && (
          <>
            <div className="pl-scrim" onClick={() => setLayoutState({ cLibrary: false })} />
            <Panel title="Recordings" actions={<Refresh p={p} />} className="pl-flyout">{lib}</Panel>
          </>
        )}
      </div>
    </>
  );
}

function RecordingC({ detail }: { detail: SessionDetail }) {
  const r = useRecording(detail);
  const s = useLayout();
  const list = useUi((u) => (u.inspectorTab === "moments" ? "moments" : "highlights"));
  // N and P step through the list that was used last; its title is lit.
  const own = s.cSide === "moments" && (list === "moments" || !s.cHighlights) ? "moments" : "highlights";
  useOwnExport((t) => t === "info" && setLayoutState({ cSide: "info" }), own);
  const both = s.cSide === "moments" && s.cHighlights;
  return (
    <>
      {r.media && s.cHighlights && (
        <>
          <div className="pl-col" style={{ width: s.highlightsW }}>
            <Panel title="Highlights" className={`is-grow ${both && own === "highlights" ? "has-keys" : ""}`} onPointerDown={() => setTab("highlights")}><div className="pl-scroll"><HighlightsTab detail={detail} /></div></Panel>
          </div>
          <Splitter axis="x" label="Resize Highlights" value={s.highlightsW} min={280} max={560} onChange={(highlightsW) => setLayoutState({ highlightsW })} />
        </>
      )}
      <div className="pl-col is-center">
        <section className="pl-panel is-grow pl-player">
          {r.player}
          {r.media && <ExportTab detail={detail} form="bar" />}
        </section>
        {r.media && <><TimelineSplit /><Timeline r={r} /></>}
      </div>
      {(s.cSide === "moments" || s.cSide === "info") && <Splitter axis="x" invert label="Resize the side panel" value={s.sideW} min={260} max={480} onChange={(sideW) => setLayoutState({ sideW })} />}
      <div className="pl-col" style={{ width: s.sideW }} hidden={s.cSide !== "moments" && s.cSide !== "info"}>
        <Panel className={`is-grow ${both && own === "moments" ? "has-keys" : ""}`} title={s.cSide === "info" ? "Info" : "Moments"} onPointerDown={() => s.cSide === "moments" && setTab("moments")} actions={<IconButton label="Close" size="sm" icon={<X size={14} />} onClick={() => { setLayoutState({ cSide: null }); setTab("highlights"); }} />}>
          {r.media && <Keep on={s.cSide === "moments"}><MomentsTab detail={detail} analysis={r.analysis} /></Keep>}
          <Keep on={s.cSide === "info"}><InfoTab detail={detail} preview={r.preview} /></Keep>
        </Panel>
      </div>
    </>
  );
}
