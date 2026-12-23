import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Collapsible, Popover, RadioGroup } from "radix-ui";
import { Brackets, ChevronDown, SlidersHorizontal, CloudUpload, FolderOpen, Scissors } from "lucide-react";
import {
  commands,
  type ExportPreset,
  type EncodeOpts,
  type ExportFolder,
  type SessionDetail,
  type StreamInfo,
  type VideoCodec,
} from "../../bindings";
import { unwrap } from "../../lib/ipc";
import { cutsLabel, joinedLength } from "../../lib/cuts";
import { formatDuration, formatTimecode } from "../../lib/format";
import { CODEC_LABELS, MIN_VIDEO_KBPS, PRESETS, PRESET_ORDER, isWiderThan16x9, maxLengthS, presetLabel, videoKbps } from "../../lib/exportPresets";
import { shortcutKeys, useShortcut } from "../../lib/shortcuts";
import { useSelectionSegments } from "../../state/cutting";
import { clipOfJob, fileName, useExports, type NewExport } from "../../state/exports";
import { defaultTitle, isConfigured, useFireshare } from "../../state/fireshare";
import { toast } from "../../state/toasts";
import { useUi } from "../../state/ui";
import { useView } from "../../state/view";
import { JobRow } from "../exports/JobRow";
import { Button, IconButton } from "../ui/Button";
import { Callout, Kbd } from "../ui/misc";

const NAME_DEBOUNCE_MS = 150;
const HEIGHTS = [1440, 1080, 720];
const FRAME_RATES = [60, 30];
const CRF_MIN = 16;
const CRF_MAX = 36;
/** `export::MAX_NAME_CHARS`. */
const MAX_NAME_CHARS = 120;

const PRESET_TEXT: Record<ExportPreset, string> = {
  discord: "H.264 · 720p60 · fits 10 MB",
  discordNitro: "H.264 · 1080p60 · fits 500 MB",
  original: "HEVC · source size · high quality",
  custom: "Your own codec, size and target",
};

const FOLDER_TEXT: Record<Exclude<ExportFolder, "ready">, string> = {
  missing: "This folder doesn't exist.",
  notAFolder: "That is a file, not a folder.",
  relative: "Enter the folder's full path.",
};

/** Selection summary, preset, output path, the Export button and this session's exports. */
export function ExportTab({ detail, form, uploadFirst: wantUpload }: { detail: SessionDetail; form?: "cards" | "rows" | "bar"; uploadFirst?: boolean }) {
  // The upload is the main button and has Ctrl+E while Fireshare is connected.
  const connected = useFireshare((s) => isConfigured(s.config));
  const uploadFirst = wantUpload && connected;
  const id = detail.summary.id;
  const video = detail.mpd?.video ?? null;
  const segments = useSelectionSegments();
  const settingsSeq = useView((s) => s.settingsSeq);
  const [preset, setPreset] = useState<ExportPreset>("original");
  const [opts, setOpts] = useState<EncodeOpts>(PRESETS.original.opts);
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const [codecs, setCodecs] = useState<VideoCodec[] | null>(null);
  /** The clip name; empty gives the default name, shown as the placeholder. */
  const [name, setName] = useState("");
  const [placeholder, setPlaceholder] = useState("");
  const [dir, setDir] = useState("");
  /** The user typed or browsed a folder; stop replacing it with the default. */
  const [dirEdited, setDirEdited] = useState(false);
  /** Why the last export didn't start: the typed folder, as it was checked. */
  const [folderProblem, setFolderProblem] = useState<{ dir: string; state: Exclude<ExportFolder, "ready"> } | null>(null);
  const folderCallout = useRef<HTMLDivElement>(null);
  const jobs = useExports((s) => s.jobs);
  const exportClip = useExports((s) => s.exportClip);
  const uploadExport = useExports((s) => s.exportAndUpload);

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
        if (active) setCodecs([]);
        toast.error(e);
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
      unwrap(commands.defaultExportPath(id, startS))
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
  const kbps = opts.target.kind === "maxSizeMb" ? videoKbps(opts.target.mb, durS) : null;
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

  /** The job for the current selection and settings, or `null` if it cannot export. */
  const jobFor = (): NewExport | null => {
    if (!segments || !canExport) return null;
    const clipName = name.trim() || null;
    const folder = dirEdited && dir.trim() ? dir.trim() : null;
    const game = detail.summary.gameName;
    const title = clipName ?? defaultTitle(game, new Date(new Date(detail.summary.startedAt).getTime() + segments[0].startS * 1000));
    return {
      gameName: game,
      export: { sessionId: id, segments, name: clipName, dir: folder, opts, preset },
      upload: null,
      defaultTitle: title,
      label: presetLabel(preset),
    };
  };

  /**
   * Whether the job's folder is there. The default one is made by the export itself; a typed one
   * that isn't there is said in the tab, and nothing is exported.
   */
  const folderReady = async (job: NewExport) => {
    const folder = job.export.dir;
    if (!folder) return true;
    try {
      const state = await unwrap(commands.checkExportDir(folder));
      setFolderProblem(state === "ready" ? null : { dir: folder, state });
      if (state === "ready") return true;
      useUi.getState().set({ inspectorTab: "export" });
    } catch (e) {
      toast.error(e);
    }
    return false;
  };

  /** The next clip gets its own name; one typed meanwhile stays. */
  const clearName = (used: string | null) => setName((n) => ((n.trim() || null) === used ? "" : n));

  const startExport = async () => {
    const job = jobFor();
    if (!job || !(await folderReady(job))) return;
    await exportClip(job, () => clearName(job.export.name));
  };

  const exportAndUpload = async () => {
    const job = jobFor();
    if (!job || !(await folderReady(job))) return;
    await uploadExport(job, () => clearName(job.export.name));
  };

  useShortcut("export", () => {
    if (canExport) void (uploadFirst ? exportAndUpload() : startExport());
    // Show why it cannot export.
    else useUi.getState().set({ inspectorTab: "export" });
  });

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
      // A plain message from Rust: no `io:` in front of it.
      toast.error(e instanceof Error ? e.message : e);
    }
  };

  // Its buttons are the way on, and it opens below the fold.
  useEffect(() => folderCallout.current?.scrollIntoView({ block: "nearest" }), [folderProblem]);

  // Also the upload of a clip of this recording that was already exported.
  const sessionJobs = jobs.filter((j) => clipOfJob(j)?.recording === id);

  // PROTOTYPE (#141): the same form as label/value rows (B) and as one strip under the video (C).
  const presetSelect = (
    <select className="select" aria-label="Preset" value={preset} title={PRESET_TEXT[preset]} onChange={(e) => choosePreset(e.target.value as ExportPreset)}>
      {PRESET_ORDER.map((p) => <option key={p} value={p}>{presetLabel(p)}</option>)}
    </select>
  );
  const nameInput = (
    <input className="input" value={name} maxLength={MAX_NAME_CHARS} placeholder={placeholder || "Clip name"} aria-label="Clip name" title="The file name and the Fireshare title" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && canExport) void startExport(); }} />
  );
  const folderRow = (
    <div className="path-row">
      <input className="input mono" value={dir} spellCheck={false} aria-label="Export folder" title={dir} onChange={(e) => { setDir(e.target.value); setDirEdited(true); }} onBlur={() => { if (!dir.trim()) setDirEdited(false); }} />
      <IconButton label="Choose folder…" variant="secondary" icon={<FolderOpen size={15} />} onClick={() => void browse()} />
    </div>
  );
  const notice = (
    <>
      {folderState && <Callout tone="warn">{FOLDER_TEXT[folderState]} <Button size="sm" onClick={chooseDefaultFolder}>Use the default folder</Button></Callout>}
      {hasSelection && tooLong && opts.target.kind === "maxSizeMb" && <Callout tone="warn">At most {formatDuration(maxLengthS(opts.target.mb))} fits in {opts.target.mb} MB. Shorten the selection.</Callout>}
      {codecMissing && <Callout tone="warn">This ffmpeg cannot encode {CODEC_LABELS[opts.codec]}; choose another codec.</Callout>}
    </>
  );
  const cuts = segments && segments.length > 1 ? ` · ${cutsLabel(segments)}` : "";
  if (form === "rows")
    return (
      <div className="export-tab is-rows">
        <div className="ex-row">
          <span className="muted">Selection</span>
          {segments ? <span className="num"><span className="mono">{formatTimecode(segments[0].startS, 1)} → {formatTimecode(segments[segments.length - 1].endS, 1)}</span> · {durS.toFixed(1)} s{cuts}</span> : <span className="faint">None: <Kbd>I</Kbd> <Kbd>O</Kbd> or Shift+drag</span>}
        </div>
        <div className="ex-row"><span className="muted">Preset</span>{presetSelect}</div>
        <div className="ex-row"><span className="muted">Name</span>{nameInput}</div>
        <div className="ex-row"><span className="muted">Folder</span>{folderRow}</div>
        <AdvancedOptions opts={opts} codecs={codecs} video={video} onChange={editOpts} open={preset === "custom"} />
        {notice}
        <div className="export-actions">
          <Button variant={uploadFirst ? "secondary" : "primary"} size="lg" icon={<Scissors size={15} />} onClick={() => void startExport()} disabled={!canExport}>Export clip {!uploadFirst && <Kbd>{shortcutKeys("export")}</Kbd>}</Button>
          <Button variant={uploadFirst ? "primary" : "secondary"} className={uploadFirst ? "is-first" : ""} size="lg" icon={<CloudUpload size={15} />} onClick={() => void exportAndUpload()} disabled={!canExport} title="Export & upload to Fireshare">Export & upload {uploadFirst && <Kbd>{shortcutKeys("export")}</Kbd>}</Button>
        </div>
      </div>
    );
  if (form === "bar")
    return (
      <div className="export-tab is-bar">
        {notice}
        <div className="ex-bar">
          {nameInput}
          {presetSelect}
          <Popover.Root>
            <Popover.Trigger asChild><Button title={`Folder and advanced options · ${dir}`} icon={<SlidersHorizontal size={14} />}>Folder, options</Button></Popover.Trigger>
            <Popover.Portal>
              <Popover.Content className="popover ex-pop" side="top" sideOffset={8}>
                <div className="section-label">Folder</div>
                {folderRow}
                <AdvancedOptions opts={opts} codecs={codecs} video={video} onChange={editOpts} open />
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
          <Button variant="primary" icon={<Scissors size={14} />} onClick={() => void startExport()} disabled={!canExport}>Export{hasSelection ? ` ${durS.toFixed(1)} s` : ""} <Kbd>{shortcutKeys("export")}</Kbd></Button>
          <Button icon={<CloudUpload size={14} />} onClick={() => void exportAndUpload()} disabled={!canExport} title="Export & upload to Fireshare">Export & upload</Button>
        </div>
      </div>
    );

  return (
    <div className={`export-tab ${form === "cards" ? "is-cards" : ""}`}>
      <section className="card selection-card">
        <div className="card-label">Selection</div>
        {segments ? (
          <>
            <div className="selection-big mono">
              {formatTimecode(segments[0].startS, 1)} <span className="faint">→</span> {formatTimecode(segments[segments.length - 1].endS, 1)}
            </div>
            <div className="muted num">
              {durS.toFixed(1)} s
              {segments.length > 1 && <> · {cutsLabel(segments)}</>}
              {opts.target.kind === "maxSizeMb" && !tooLong && <> · ≤ {opts.target.mb} MB</>}
            </div>
          </>
        ) : (
          <p className="muted">
            Press <Kbd>I</Kbd> and <Kbd>O</Kbd> at the playhead, Shift+drag on the timeline, or use <Brackets size={12} /> Select on a
            moment. <Kbd>{shortcutKeys("cut")}</Kbd> cuts a part out of the selection.
          </p>
        )}
      </section>

      <section className="export-section">
        <div className="section-label">Preset</div>
        <RadioGroup.Root className="preset-cards" value={preset} onValueChange={(v) => choosePreset(v as ExportPreset)} aria-label="Preset">
          {PRESET_ORDER.map((p) => (
            <RadioGroup.Item key={p} value={p} className="preset-card">
              <span className="preset-name">{presetLabel(p)}</span>
              <span className="preset-text faint">{PRESET_TEXT[p]}</span>
            </RadioGroup.Item>
          ))}
        </RadioGroup.Root>
        <AdvancedOptions opts={opts} codecs={codecs} video={video} onChange={editOpts} open={preset === "custom"} />
      </section>

      <section className="export-section">
        <div className="section-label">Name</div>
        <input
          className="input"
          value={name}
          maxLength={MAX_NAME_CHARS}
          placeholder={placeholder || "Clip name"}
          aria-label="Clip name"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && canExport) void startExport();
          }}
        />
        <p className="hint muted">The file name and the Fireshare title.</p>
      </section>

      <section className="export-section">
        <div className="section-label">Folder</div>
        <div className="path-row">
          <input
            className="input mono"
            value={dir}
            placeholder="Export folder"
            spellCheck={false}
            aria-label="Export folder"
            onChange={(e) => {
              setDir(e.target.value);
              setDirEdited(true);
            }}
            title={dir}
            // Empty means the default folder, so show which one that is.
            onBlur={() => {
              if (!dir.trim()) setDirEdited(false);
            }}
          />
          <IconButton label="Choose folder…" variant="secondary" icon={<FolderOpen size={16} />} onClick={() => void browse()} />
        </div>
        {folderState && (
          <div ref={folderCallout}>
            <Callout tone="warn">
              {FOLDER_TEXT[folderState]}
              <div className="row">
                {folderState === "missing" && (
                  <Button size="sm" onClick={() => void createFolder(dir.trim())}>
                    Create it
                  </Button>
                )}
                <Button size="sm" onClick={chooseDefaultFolder}>
                  Use the default folder
                </Button>
              </div>
            </Callout>
          </div>
        )}
      </section>

      {hasSelection && tooLong && opts.target.kind === "maxSizeMb" && (
        <Callout tone="warn">
          At most {formatDuration(maxLengthS(opts.target.mb))} fits in {opts.target.mb} MB. Shorten the selection.
        </Callout>
      )}
      {codecMissing && <Callout tone="warn">This ffmpeg cannot encode {CODEC_LABELS[opts.codec]}; choose another codec.</Callout>}

      <div className="export-actions">
        <Button variant="primary" size="lg" className="export-button" icon={<Scissors size={16} />} onClick={() => void startExport()} disabled={!canExport}>
          Export clip
          <Kbd>{shortcutKeys("export")}</Kbd>
        </Button>
        <Button size="lg" className="export-button" icon={<CloudUpload size={16} />} onClick={() => void exportAndUpload()} disabled={!canExport}>
          Export & upload to Fireshare
        </Button>
      </div>

      {!form && sessionJobs.length > 0 && (
        <section className="export-section">
          <div className="section-label">This recording</div>
          <ul className="job-list">
            {[...sessionJobs].reverse().map((j) => (
              <JobRow key={j.jobId} job={j} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** Codec, size, frame rate, crop and target of an export. */
function AdvancedOptions({
  opts,
  codecs,
  video,
  onChange,
  open,
}: {
  opts: EncodeOpts;
  codecs: VideoCodec[] | null;
  video: StreamInfo | null;
  onChange: (patch: Partial<EncodeOpts>) => void;
  open: boolean;
}) {
  const offered = codecs ?? [opts.codec];
  const sourceH = video?.height ?? null;
  return (
    <Collapsible.Root className="export-advanced" defaultOpen={open}>
      <Collapsible.Trigger className="link-button">
        Advanced <ChevronDown size={13} className="chevron" aria-hidden />
      </Collapsible.Trigger>
      <Collapsible.Content className="form-grid">
        <label>
          <span>Codec</span>
          <select className="select" value={opts.codec} onChange={(e) => onChange({ codec: e.target.value as VideoCodec })}>
            {offered.map((c) => (
              <option key={c} value={c}>
                {CODEC_LABELS[c]}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Height</span>
          <select
            className="select"
            value={opts.maxHeight ?? ""}
            onChange={(e) => onChange({ maxHeight: e.target.value ? Number(e.target.value) : null })}
          >
            <option value="">Source{sourceH ? ` (${sourceH}p)` : ""}</option>
            {HEIGHTS.map((h) => (
              <option key={h} value={h} disabled={sourceH !== null && h >= sourceH}>
                {h}p
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Frame rate</span>
          <select className="select" value={opts.fps ?? ""} onChange={(e) => onChange({ fps: e.target.value ? Number(e.target.value) : null })}>
            <option value="">Source</option>
            {FRAME_RATES.map((f) => (
              <option key={f} value={f}>
                {f} fps
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Target</span>
          <select
            className="select"
            value={opts.target.kind}
            onChange={(e) => onChange({ target: e.target.value === "crf" ? { kind: "crf", q: 22 } : { kind: "maxSizeMb", mb: 10 } })}
          >
            <option value="crf">Quality</option>
            <option value="maxSizeMb">Max size</option>
          </select>
        </label>
        {opts.target.kind === "crf" ? (
          <label className="span-2" title="Lower is better quality and a bigger file">
            <span>Quality {opts.target.q}</span>
            <input
              type="range"
              className="range"
              min={CRF_MIN}
              max={CRF_MAX}
              value={opts.target.q}
              onChange={(e) => onChange({ target: { kind: "crf", q: Number(e.target.value) } })}
            />
          </label>
        ) : (
          <label>
            <span>Max size (MB)</span>
            <input
              className="input"
              type="number"
              min={1}
              value={opts.target.mb}
              onChange={(e) => onChange({ target: { kind: "maxSizeMb", mb: Math.max(1, Math.round(Number(e.target.value)) || 1) } })}
            />
          </label>
        )}
        {isWiderThan16x9(video?.width, video?.height) && (
          <label className="check span-2">
            <input type="checkbox" checked={opts.crop16x9} onChange={(e) => onChange({ crop16x9: e.target.checked })} />
            <span>Crop to 16:9 (centre)</span>
          </label>
        )}
      </Collapsible.Content>
    </Collapsible.Root>
  );
}
