import { useCallback, useEffect, useState } from "react";
import { Tooltip } from "radix-ui";
import { Check, FolderSearch, MousePointerClick, X } from "lucide-react";
import { commands, type DiscoveryInfo, type SessionDetail, type SessionSummary } from "./bindings";
import { unwrap } from "./lib/ipc";
import { SHORTCUTS, useShortcut } from "./lib/shortcuts";
import { openShortcuts, useShortcutsOverlay } from "./state/shortcutsOverlay";
import { checkForUpdate, type Update } from "./lib/updater";
import { toast } from "./state/toasts";
import { useUi } from "./state/ui";
import { useView } from "./state/view";
import { useFireshare } from "./state/fireshare";
import { loadHighlightCounts } from "./state/highlightCounts";
import { readRecording } from "./state/openRecording";
import { useGlow } from "./state/glow";
import { useReviewStatesLoading } from "./state/reviewStates";
import { closeClipEditor, useClipEditor } from "./state/clipEditor";
import { ClipEditor } from "./components/clipEditor/ClipEditor";
import { LeaveQuestion } from "./components/clipEditor/LeaveQuestion";
import { ClippedQuestion } from "./components/exports/ClippedQuestion";
import { Editor } from "./components/editor/Editor";
import { LeftColumn } from "./components/frame/LeftColumn";
import { LeftRail } from "./components/frame/LeftRail";
import { Panel } from "./components/frame/Panel";
import { StatusBar } from "./components/frame/StatusBar";
import { SettingsDialog } from "./components/settings/SettingsDialog";
import { UploadDialog } from "./components/fireshare/UploadDialog";
import { ShortcutsOverlay } from "./components/ShortcutsOverlay";
import { Toasts } from "./components/Toasts";
import { TopBar } from "./components/TopBar";
import { UpdatePrompt } from "./components/UpdatePrompt";
import { Button } from "./components/ui/Button";
import { EmptyState, Kbd, Spinner } from "./components/ui/misc";

/** Shown on the empty stage. */
const HINTS = ["playPause", "nextSpike", "setIn", "export", "shortcuts"] as const;

export default function App() {
  const [sessions, setSessions] = useState<SessionSummary[] | null>(null);
  const [info, setInfo] = useState<DiscoveryInfo | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const shortcutsOpen = useShortcutsOverlay((s) => s.open);
  const [update, setUpdate] = useState<Update | null>(null);
  const clipEntry = useClipEditor((s) => s.entry);

  const load = useCallback(
    () =>
      Promise.all([unwrap(commands.listSessions()), unwrap(commands.getDiscoveryInfo())])
        .then(async ([list, discovery]) => {
          // Before the list shows, so a short recording with suggestions isn't hidden at first.
          await loadHighlightCounts(list.map((s) => s.id));
          setSessions(list);
          setInfo(discovery);
          // Reopen the recording of the last run.
          setSelectedId((cur) => {
            if (cur) return cur;
            const last = useUi.getState().lastSessionId;
            return last && list.some((s) => s.id === last) ? last : null;
          });
        })
        .catch(toast.error),
    [],
  );

  const refresh = useCallback(() => {
    setLoading(true);
    void load().finally(() => setLoading(false));
  }, [load]);

  useEffect(() => {
    void load();
  }, [load]);

  // A gather run may have finished while the window was in the background.
  useEffect(() => {
    if (!sessions) return;
    const reread = () => void loadHighlightCounts(sessions.map((s) => s.id));
    window.addEventListener("focus", reread);
    return () => window.removeEventListener("focus", reread);
  }, [sessions]);

  // One quiet update check shortly after start; offline or rate-limited is not worth a toast.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      checkForUpdate().then(
        (u) => u && setUpdate(u),
        (e: unknown) => console.warn("update check failed:", e),
      );
    }, 5000);
    return () => window.clearTimeout(timer);
  }, []);

  const select = async (id: string) => {
    if (!(await closeClipEditor())) return;
    setSelectedId(id);
    useUi.getState().set({ lastSessionId: id });
  };

  useEffect(() => {
    if (!selectedId) return;
    let cancelled = false;
    readRecording(selectedId)
      .then(({ detail, show }) => {
        if (cancelled) return;
        show();
        setDetail(detail);
      })
      .catch((e: unknown) => !cancelled && toast.error(e));
    return () => {
      cancelled = true;
    };
  }, [selectedId, sessions]);

  const closeSettings = () => {
    setSettingsOpen(false);
    useView.getState().bumpSettings();
  };

  // Fireshare: whether uploads are set up, and "Open settings" from the upload dialog.
  useEffect(() => {
    useFireshare.getState().loadConfig().catch((e: unknown) => console.warn("fireshare config", e));
    return useFireshare.subscribe((s, prev) => {
      if (s.settingsSeq !== prev.settingsSeq) setSettingsOpen(true);
    });
  }, []);

  useReviewStatesLoading();

  useShortcut("shortcuts", () => openShortcuts());
  useShortcut("settings", () => setSettingsOpen(true));

  const visibleDetail = detail && detail.summary.id === selectedId ? detail : null;
  const noRecordings = sessions !== null && sessions.length === 0;
  // Also while a clip is open: the recording is still the one behind it.
  useGlow(noRecordings ? null : selectedId);

  return (
    <Tooltip.Provider delayDuration={450} skipDelayDuration={200}>
      <div className="app">
        <TopBar session={clipEntry ? null : (visibleDetail?.summary ?? null)} onSettings={() => setSettingsOpen(true)} onShortcuts={() => openShortcuts()} />

        <div className="workspace">
          <LeftRail />
          <LeftColumn
            sessions={sessions}
            selectedId={selectedId}
            loading={loading || sessions === null}
            onSelect={(id) => void select(id)}
            onRefresh={refresh}
          />
          {/* First, so that a library that turns up empty doesn't take the open clip away. */}
          {clipEntry ? (
            <ClipEditor key={clipEntry.videoId} entry={clipEntry} sessions={sessions ?? []} backTo={selectedId} />
          ) : visibleDetail && !noRecordings ? (
            <Editor key={visibleDetail.summary.id} detail={visibleDetail} />
          ) : (
            <main className="column column-middle">
              <Panel label="Recording">
                {noRecordings ? (
                  <Onboarding info={info} onChoose={() => setSettingsOpen(true)} />
                ) : selectedId ? (
                  <div className="center-fill">
                    <Spinner size={22} />
                  </div>
                ) : (
                  <PickARecording />
                )}
              </Panel>
            </main>
          )}
        </div>
        <StatusBar />

        <SettingsDialog
          open={settingsOpen}
          info={info}
          onClose={closeSettings}
          onChanged={refresh}
          onShowShortcuts={() => {
            closeSettings();
            openShortcuts();
          }}
          onUpdate={setUpdate}
        />
        <UploadDialog />
        <LeaveQuestion />
        <ClippedQuestion />
        <ShortcutsOverlay
          open={shortcutsOpen}
          onClose={() => useShortcutsOverlay.getState().set(false)}
          recordingOpen={!noRecordings && (visibleDetail?.summary.durationS ?? 0) > 0}
        />
        <Toasts>{update && <UpdatePrompt update={update} onLater={() => setUpdate(null)} />}</Toasts>
      </div>
    </Tooltip.Provider>
  );
}

/** Nothing is open yet: what to do, and the keys that help. */
function PickARecording() {
  return (
    <EmptyState icon={<MousePointerClick size={30} />} title="Pick a recording" className="stage-empty">
      <p className="muted">Choose a recording or clip in the library to watch it, find the moments and cut a clip.</p>
      <dl className="hint-keys">
        {HINTS.map((id) => {
          const s = SHORTCUTS.find((x) => x.id === id);
          return (
            s && (
              <div key={id}>
                <dt>
                  <Kbd>{s.keys}</Kbd>
                </dt>
                <dd>{s.action}</dd>
              </div>
            )
          );
        })}
      </dl>
    </EmptyState>
  );
}

/** No recordings found: where the app looked, and how to point it elsewhere. */
function Onboarding({ info, onChoose }: { info: DiscoveryInfo | null; onChoose: () => void }) {
  return (
    <EmptyState icon={<FolderSearch size={30} />} title="No recordings found" className="onboarding">
      <p className="muted">
        SteamReplay lists Steam's background recordings and saved clips. Turn on background recording in Steam (Settings → Game Recording), play
        a bit, then refresh.
      </p>
      <h4 className="subheading">Checked these Steam folders</h4>
      <ul className="checks">
        {info?.checkedRoots.map((c) => (
          <li key={c.path} className={c.exists ? "" : "faint"}>
            {c.exists ? <Check size={14} className="ok" /> : <X size={14} />}
            <span className="break">{c.path}</span>
          </li>
        ))}
        {info?.recordingsRootOverride && (
          <li>
            <span>Override:</span> <span className="break">{info.recordingsRootOverride}</span>
          </li>
        )}
      </ul>
      <Button variant="primary" onClick={onChoose}>
        Choose recordings folder…
      </Button>
    </EmptyState>
  );
}
