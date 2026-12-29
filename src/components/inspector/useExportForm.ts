import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { commands, type EncodeOpts, type ExportFolder, type ExportPreset, type SessionDetail, type VideoCodec } from "../../bindings";
import { joinedLength } from "../../lib/cuts";
import { MIN_VIDEO_KBPS, PRESETS, presetLabel, soundKbps, videoKbps } from "../../lib/exportPresets";
import { fileName } from "../../lib/format";
import { errorMessage, unwrap } from "../../lib/ipc";
import { useShortcut } from "../../lib/shortcuts";
import { hintNothingToExport, useSelectionSegments } from "../../state/cutting";
import { useExports, type NewExport } from "../../state/exports";
import { defaultTitle } from "../../state/fireshare";
import { openPanel } from "../../state/panels";
import { toast } from "../../state/toasts";
import { videoStart } from "../../state/videoStart";
import { useView } from "../../state/view";

const NAME_DEBOUNCE_MS = 150;

export type ExportForm = ReturnType<typeof useExportForm>;

/**
 * What the export form holds and does, with its shortcut. It lives above the tabs, so that the main
 * button also works from the folded panel's title line.
 */
export function useExportForm(detail: SessionDetail) {
  const id = detail.summary.id;
  const segments = useSelectionSegments();
  const settingsSeq = useView((s) => s.settingsSeq);
  const [preset, setPreset] = useState<ExportPreset>("original");
  const [opts, setOpts] = useState<EncodeOpts>(PRESETS.original.opts);
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const [codecs, setCodecs] = useState<VideoCodec[] | null>(null);
  /** Why the codecs could not be asked for. */
  const [codecsError, setCodecsError] = useState<string | null>(null);
  /** The clip name; empty gives the default name, shown as the placeholder. */
  const [name, setName] = useState("");
  const [placeholder, setPlaceholder] = useState("");
  const [dir, setDir] = useState("");
  /** The user typed or browsed a folder; stop replacing it with the default. */
  const [dirEdited, setDirEdited] = useState(false);
  /** Why the last export didn't start: the typed folder, as it was checked. */
  const [folderProblem, setFolderProblem] = useState<{ dir: string; state: Exclude<ExportFolder, "ready"> } | null>(null);
  /** Bumped when an export was asked for that can't run: the form brings the reason in sight. */
  const [reasonSeq, setReasonSeq] = useState(0);

  // The last used preset and options (again when the settings dialog may have changed them).
  useEffect(() => {
    let active = true;
    unwrap(commands.getExportPrefs())
      .then((p) => {
        if (!active) return;
        setPreset(p.preset);
        setOpts(p.preset === "custom" ? p.opts : PRESETS[p.preset].opts);
      })
      .catch(() => {})
      .finally(() => active && setPrefsLoaded(true));
    return () => {
      active = false;
    };
  }, [settingsSeq]);

  useEffect(() => {
    if (!prefsLoaded) return;
    unwrap(commands.setExportPrefs({ preset, opts })).catch((e: unknown) =>
      console.warn("could not store the export settings", e),
    );
  }, [prefsLoaded, preset, opts]);

  // Codecs this ffmpeg and GPU can encode (it may detect the GPU).
  const wantCodecs = codecs === null;
  useEffect(() => {
    if (!wantCodecs) return;
    let active = true;
    unwrap(commands.getExportCapabilities(id))
      .then((c) => active && setCodecs(c))
      .catch((e: unknown) => {
        if (!active) return;
        setCodecs([]);
        setCodecsError(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [id, wantCodecs]);

  useEffect(() => {
    if (dirEdited) return;
    let active = true;
    unwrap(commands.defaultExportDir(id))
      .then((d) => active && setDir(d))
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [id, dirEdited, settingsSeq]);

  const startS = segments && segments[0].startS;
  // The default file name follows the selection.
  useEffect(() => {
    if (startS === null) return;
    let active = true;
    const timer = window.setTimeout(() => {
      unwrap(commands.defaultExportPath(id, startS, null))
        .then((p) => active && setPlaceholder(fileName(p).replace(/\.mp4$/i, "")))
        .catch(() => {});
    }, NAME_DEBOUNCE_MS);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [id, startS]);

  const hasSelection = segments !== null;
  const durS = segments ? joinedLength(segments) : 0;
  const kbps = opts.target.kind === "maxSizeMb" ? videoKbps(opts.target.mb, durS, soundKbps(detail.separateTracks)) : null;
  const tooLong = hasSelection && kbps !== null && kbps < MIN_VIDEO_KBPS;
  const codecMissing = codecs !== null && !codecs.includes(opts.codec);
  const canExport = hasSelection && !tooLong && !codecMissing;

  const choosePreset = (p: ExportPreset) => {
    setPreset(p);
    if (p !== "custom") setOpts(PRESETS[p].opts);
  };
  /** Any change in "Advanced" makes the options custom. */
  const editOpts = (patch: Partial<EncodeOpts>) => {
    setOpts((o) => ({ ...o, ...patch }));
    setPreset("custom");
  };

  const browse = async () => {
    try {
      const chosen = await open({ directory: true, defaultPath: dir || undefined, title: "Choose the folder for this clip" });
      if (typeof chosen === "string") {
        setDir(chosen);
        setDirEdited(true);
      }
    } catch (e) {
      toast.error(e);
    }
  };

  /** Opens and unfolds the form where it says why it can't export. */
  const showReason = () => {
    openPanel("export");
    setReasonSeq((n) => n + 1);
  };

  /** The job for the current selection and settings, or `null` if it cannot export. */
  const jobFor = (): NewExport | null => {
    if (!segments || !canExport) return null;
    const clipName = name.trim() || null;
    const folder = dirEdited && dir.trim() ? dir.trim() : null;
    const game = detail.summary.gameName;
    const title = clipName ?? defaultTitle(game, new Date(new Date(detail.summary.startedAt).getTime() + segments[0].startS * 1000));
    return {
      gameName: game,
      export: { sessionId: id, offsetS: videoStart(id), segments, name: clipName, dir: folder, opts, preset, hasTracks: detail.separateTracks },
      upload: null,
      defaultTitle: title,
      label: presetLabel(preset),
    };
  };

  /**
   * Whether the job's folder is there. The default one is made by the export itself; a typed one
   * that isn't there is said in the form, and nothing is exported.
   */
  const folderReady = async (job: NewExport) => {
    const folder = job.export.dir;
    if (!folder) return true;
    try {
      const state = await unwrap(commands.checkExportDir(folder));
      setFolderProblem(state === "ready" ? null : { dir: folder, state });
      if (state === "ready") return true;
      showReason();
    } catch (e) {
      toast.error(e);
    }
    return false;
  };

  /** The next clip gets its own name; one typed meanwhile stays. */
  const clearName = (used: string | null) => setName((n) => ((n.trim() || null) === used ? "" : n));

  /** Asks for the export, or shows why there is none. */
  const start = (action: "exportMain" | "exportClip" | "exportAndUpload") => {
    const job = jobFor();
    if (!job) return showReason();
    void useExports.getState()[action](job, () => clearName(job.export.name), () => folderReady(job));
  };

  const exportMain = () => {
    hintNothingToExport();
    start("exportMain");
  };
  const exportClip = () => start("exportClip");
  const exportAndUpload = () => start("exportAndUpload");

  // Held down, it runs once.
  useShortcut("export", (e) => e.repeat || exportMain());

  /** The problem of the folder in the field now; typing another one hides it. */
  const folderState = folderProblem && dirEdited && folderProblem.dir === dir.trim() ? folderProblem.state : null;

  const chooseDefaultFolder = () => {
    setDirEdited(false);
    setFolderProblem(null);
  };

  const createFolder = async (folder: string) => {
    try {
      await unwrap(commands.createExportDir(folder));
      // Only this folder's notice: another one may have come up while it was made.
      setFolderProblem((p) => (p?.dir === folder ? null : p));
    } catch (e) {
      toast.error(e);
    }
  };

  /** Empty means the default folder, so show which one that is. */
  const leaveFolder = () => {
    if (!dir.trim()) setDirEdited(false);
  };

  return {
    segments,
    durS,
    preset,
    choosePreset,
    opts,
    editOpts,
    codecs,
    codecsError,
    retryCodecs: () => {
      setCodecsError(null);
      setCodecs(null);
    },
    name,
    setName,
    placeholder,
    dir,
    typeFolder: (folder: string) => {
      setDir(folder);
      setDirEdited(true);
    },
    leaveFolder,
    browse,
    folderState,
    createFolder,
    chooseDefaultFolder,
    tooLong,
    codecMissing,
    canExport,
    reasonSeq,
    exportMain,
    exportClip,
    exportAndUpload,
  };
}
