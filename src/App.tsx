import { useEffect, useState } from "react";
import { Tooltip } from "radix-ui";
import { useShortcut } from "./lib/shortcuts";
import { openShortcuts, useShortcutsOverlay } from "./state/shortcutsOverlay";
import { checkForUpdate, type Update } from "./lib/updater";
import { useView } from "./state/view";
import { useFireshare } from "./state/fireshare";
import { useSettingsDialog } from "./state/settingsDialog";
import { loadHighlightCounts } from "./state/highlightCounts";
import { useGlow } from "./state/glow";
import { loadRecordings, openRecording, useRecordings } from "./state/recordings";
import { useReviewStatesLoading } from "./state/reviewStates";
import { useClipDownloading } from "./state/clipDownloads";
import { closeClipEditor, useClipEditor } from "./state/clipEditor";
import { ClipEditor } from "./components/clipEditor/ClipEditor";
import { LeaveQuestion } from "./components/clipEditor/LeaveQuestion";
import { TakenQuestion } from "./components/clipEditor/TakenQuestion";
import { ClippedQuestion } from "./components/exports/ClippedQuestion";
import { Editor } from "./components/editor/Editor";
import { LeftColumn } from "./components/frame/LeftColumn";
import { LeftRail } from "./components/frame/LeftRail";
import { NoRecording } from "./components/frame/NoRecording";
import { OpeningRecording } from "./components/frame/OpeningRecording";
import { StatusBar } from "./components/frame/StatusBar";
import { SettingsDialog } from "./components/settings/SettingsDialog";
import { UploadDialog } from "./components/fireshare/UploadDialog";
import { ShortcutsOverlay } from "./components/ShortcutsOverlay";
import { Toasts } from "./components/Toasts";
import { TopBar } from "./components/TopBar";
import { UpdatePrompt } from "./components/UpdatePrompt";
import { Switcher } from "./proto/smallWords/Switcher";

export default function App() {
  const sessions = useRecordings((s) => s.sessions);
  const info = useRecordings((s) => s.info);
  const selectedId = useRecordings((s) => s.selectedId);
  const recording = useRecordings((s) => s.recording);
  const settingsOpen = useSettingsDialog((s) => s.open);
  const setSettingsOpen = useSettingsDialog((s) => s.set);
  const shortcutsOpen = useShortcutsOverlay((s) => s.open);
  const [update, setUpdate] = useState<Update | null>(null);
  const clipEntry = useClipEditor((s) => s.entry);

  useEffect(() => {
    void loadRecordings();
  }, []);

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
    if (await closeClipEditor()) await openRecording(id);
  };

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
  }, [setSettingsOpen]);

  useReviewStatesLoading();
  useClipDownloading();

  useShortcut("shortcuts", () => openShortcuts());
  useShortcut("settings", () => setSettingsOpen(true));

  // The list knows it before the recording is read.
  const summary = recording?.kind === "ready" ? recording.detail.summary : (sessions?.find((s) => s.id === selectedId) ?? null);
  // Also while a clip is open: the recording is still the one behind it.
  useGlow(recording?.kind === "failed" ? null : selectedId);

  return (
    <Tooltip.Provider delayDuration={450} skipDelayDuration={200}>
      <div className="app">
        <TopBar session={clipEntry ? null : summary} onSettings={() => setSettingsOpen(true)} onShortcuts={() => openShortcuts()} />

        <div className="workspace">
          <LeftRail />
          <LeftColumn onSelect={(id) => void select(id)} />
          {/* First, so that a library that turns up empty doesn't take the open clip away. */}
          {clipEntry ? (
            <ClipEditor key={clipEntry.videoId} entry={clipEntry} sessions={sessions ?? []} backTo={selectedId} />
          ) : recording?.kind === "ready" ? (
            <Editor key={recording.detail.summary.id} detail={recording.detail} />
          ) : recording?.kind === "opening" ? (
            <OpeningRecording hasMedia={(summary?.durationS ?? 1) > 0} />
          ) : (
            <NoRecording onChooseFolder={() => setSettingsOpen(true)} />
          )}
        </div>
        <StatusBar />
        <Switcher />

        <SettingsDialog
          open={settingsOpen}
          info={info}
          onClose={closeSettings}
          onChanged={() => void loadRecordings()}
          onShowShortcuts={() => {
            closeSettings();
            openShortcuts();
          }}
          onUpdate={setUpdate}
        />
        <UploadDialog />
        <LeaveQuestion />
        <TakenQuestion />
        <ClippedQuestion />
        <ShortcutsOverlay
          open={shortcutsOpen}
          onClose={() => useShortcutsOverlay.getState().set(false)}
          recordingOpen={recording?.kind === "ready" && recording.detail.summary.durationS > 0}
        />
        <Toasts>{update && <UpdatePrompt update={update} onLater={() => setUpdate(null)} />}</Toasts>
      </div>
    </Tooltip.Provider>
  );
}
