import { useEffect, useRef, type ReactNode } from "react";
import { Collapsible } from "radix-ui";
import { Brackets, ChevronDown, CloudUpload, FolderOpen, Scissors } from "lucide-react";
import type { EncodeOpts, ExportFolder, ExportPreset, SessionDetail, StreamInfo, VideoCodec } from "../../bindings";
import { cutsLabel } from "../../lib/cuts";
import { CODEC_LABELS, PRESET_ORDER, isWiderThan16x9, maxLengthS, presetLabel, soundKbps } from "../../lib/exportPresets";
import { formatDuration, formatTimecode } from "../../lib/format";
import { shortcutKeys } from "../../lib/shortcuts";
import { useConnectedServer } from "../../state/fireshare";
import { Button, IconButton } from "../ui/Button";
import { Callout, Kbd } from "../ui/misc";
import { Slider } from "../ui/Slider";
import { Tip } from "../ui/Tooltip";
import { onNameKey } from "./exportKeys";
import type { ExportForm } from "./useExportForm";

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

/** The export form as label/value rows, which scroll, above its buttons, which don't. */
export function ExportTab({ detail, form }: { detail: SessionDetail; form: ExportForm }) {
  const { segments, opts, preset, dir, folderState, reasonSeq } = form;
  const selection = useRef<HTMLDivElement>(null);
  const notices = useRef<HTMLDivElement>(null);
  const reason = segments ? notices : selection;

  useEffect(() => {
    if (reasonSeq > 0) reason.current?.scrollIntoView({ block: "nearest" });
    // Only when asked: a selection made later must not scroll the form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reasonSeq]);

  return (
    <div className="export-tab">
      <div className="export-form">
        <div className="export-rows">
          <div className="export-row export-selection" ref={selection}>
            <span>Selection</span>
            {segments ? (
              <span className="num">
                <span className="export-range">
                  {formatTimecode(segments[0].startS, 1)} → {formatTimecode(segments[segments.length - 1].endS, 1)}
                </span>
                {" · "}
                {form.durS.toFixed(1)} s{segments.length > 1 && <> · {cutsLabel(segments)}</>}
                {opts.target.kind === "maxSizeMb" && !form.tooLong && <> · ≤ {opts.target.mb} MB</>}
              </span>
            ) : (
              <span className="export-hint">
                None. Press <Kbd>{shortcutKeys("setIn")}</Kbd> and <Kbd>{shortcutKeys("setOut")}</Kbd>, Shift+drag on the timeline, or use{" "}
                <Brackets size={12} aria-hidden /> Select on a moment.
              </span>
            )}
          </div>
          <SelectRow label="Preset" value={preset} title={PRESET_TEXT[preset]} onChange={(v) => form.choosePreset(v as ExportPreset)}>
            {PRESET_ORDER.map((p) => (
              <option key={p} value={p}>
                {presetLabel(p)}
              </option>
            ))}
          </SelectRow>
          <label className="export-row">
            <span>Name</span>
            <input
              className="input"
              value={form.name}
              maxLength={MAX_NAME_CHARS}
              placeholder={form.placeholder || "Clip name"}
              title="The file name and the Fireshare title"
              aria-label="Clip name"
              onChange={(e) => form.setName(e.target.value)}
              onKeyDown={(e) => onNameKey(e, form.exportMain)}
            />
          </label>
          <div className="export-row">
            <span>Folder</span>
            <div className="path-row">
              <input
                className="input"
                value={dir}
                placeholder="Export folder"
                spellCheck={false}
                aria-label="Export folder"
                title={dir}
                onChange={(e) => form.typeFolder(e.target.value)}
                onBlur={form.leaveFolder}
              />
              <IconButton label="Choose folder…" variant="secondary" icon={<FolderOpen size={15} />} onClick={() => void form.browse()} />
            </div>
          </div>
        </div>
        <AdvancedOptions opts={opts} codecs={form.codecs} video={detail.mpd?.video ?? null} onChange={form.editOpts} open={preset === "custom"} />

        <div className="export-notices" ref={notices}>
          {folderState && (
            <Callout tone="warn">
              {FOLDER_TEXT[folderState]}
              <div className="row">
                {folderState === "missing" && (
                  <Button size="sm" onClick={() => void form.createFolder(dir.trim())}>
                    Create it
                  </Button>
                )}
                <Button size="sm" onClick={form.chooseDefaultFolder}>
                  Use the default folder
                </Button>
              </div>
            </Callout>
          )}
          {form.tooLong && opts.target.kind === "maxSizeMb" && (
            <Callout tone="warn">
              At most {formatDuration(maxLengthS(opts.target.mb, soundKbps(detail.separateTracks)))} fits in {opts.target.mb} MB. Shorten the selection.
            </Callout>
          )}
          {form.codecsError !== null && (
            <Callout tone="danger">
              Could not find out what ffmpeg can encode: {form.codecsError}
              <div className="row">
                <Button size="sm" onClick={form.retryCodecs}>
                  Retry
                </Button>
              </div>
            </Callout>
          )}
          {form.codecMissing && form.codecsError === null && <Callout tone="warn">This ffmpeg cannot encode {CODEC_LABELS[opts.codec]}; choose another codec.</Callout>}
        </div>
      </div>
      <ExportButtons form={form} />
    </div>
  );
}

/** The main button first. The upload is the main one while Fireshare is connected. */
function ExportButtons({ form }: { form: ExportForm }) {
  const connected = useConnectedServer() !== null;
  return (
    <div className="export-actions">
      <MainExportButton form={form} />
      {connected ? (
        <Tip label="Export the clip without uploading it">
          <Button size="lg" icon={<Scissors size={15} />} onClick={form.exportClip} disabled={!form.canExport}>
            Export clip
          </Button>
        </Tip>
      ) : (
        <Tip label="Export & upload to Fireshare">
          <Button size="lg" icon={<CloudUpload size={15} />} onClick={form.exportAndUpload} disabled={!form.canExport}>
            Export & upload
          </Button>
        </Tip>
      )}
    </div>
  );
}

/**
 * What Ctrl+E does, as a button. `inTitle`: the small one in the folded panel's title line. That one
 * can always be pressed, as pressing it is the way to see why it can't export.
 */
export function MainExportButton({ form, inTitle = false }: { form: ExportForm; inTitle?: boolean }) {
  const connected = useConnectedServer() !== null;
  const Icon = connected ? CloudUpload : Scissors;
  return (
    <Tip label={connected ? "Export & upload to Fireshare" : "Export the selection"} shortcut="export">
      <Button
        variant="primary"
        size={inTitle ? "sm" : "lg"}
        icon={!inTitle && <Icon size={15} />}
        onClick={form.exportMain}
        disabled={!inTitle && !form.canExport}
      >
        {connected ? "Export & upload" : "Export clip"}
        {!inTitle && <Kbd>{shortcutKeys("export")}</Kbd>}
      </Button>
    </Tip>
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
      <Collapsible.Content className="export-rows">
        <SelectRow label="Codec" value={opts.codec} onChange={(v) => onChange({ codec: v as VideoCodec })}>
          {offered.map((c) => (
            <option key={c} value={c}>
              {CODEC_LABELS[c]}
            </option>
          ))}
        </SelectRow>
        <SelectRow label="Height" value={opts.maxHeight ?? ""} onChange={(v) => onChange({ maxHeight: v ? Number(v) : null })}>
          <option value="">Source{sourceH ? ` (${sourceH}p)` : ""}</option>
          {HEIGHTS.map((h) => (
            <option key={h} value={h} disabled={sourceH !== null && h >= sourceH}>
              {h}p
            </option>
          ))}
        </SelectRow>
        <SelectRow label="Frame rate" value={opts.fps ?? ""} onChange={(v) => onChange({ fps: v ? Number(v) : null })}>
          <option value="">Source</option>
          {FRAME_RATES.map((f) => (
            <option key={f} value={f}>
              {f} fps
            </option>
          ))}
        </SelectRow>
        <SelectRow
          label="Target"
          value={opts.target.kind}
          onChange={(v) => onChange({ target: v === "crf" ? { kind: "crf", q: 22 } : { kind: "maxSizeMb", mb: 10 } })}
        >
          <option value="crf">Quality</option>
          <option value="maxSizeMb">Max size</option>
        </SelectRow>
        {opts.target.kind === "crf" ? (
          <div className="export-row" title="Lower is better quality and a bigger file">
            <span className="num">Quality {opts.target.q}</span>
            <Slider label="Quality" value={opts.target.q} min={CRF_MIN} max={CRF_MAX} onChange={(q) => onChange({ target: { kind: "crf", q } })} />
          </div>
        ) : (
          <label className="export-row">
            <span>Max MB</span>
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
          <label className="export-row">
            <span>Crop</span>
            <span className="export-check">
              <input type="checkbox" checked={opts.crop16x9} onChange={(e) => onChange({ crop16x9: e.target.checked })} />
              To 16:9 (centre)
            </span>
          </label>
        )}
      </Collapsible.Content>
    </Collapsible.Root>
  );
}

type SelectRowProps = { label: string; value: string | number; title?: string; onChange: (value: string) => void; children: ReactNode };

function SelectRow({ label, value, title, onChange, children }: SelectRowProps) {
  return (
    <label className="export-row">
      <span>{label}</span>
      <select
        className="select"
        value={value}
        title={title}
        onChange={(e) => {
          onChange(e.target.value);
          // Picked with the mouse: the next key is a shortcut again, not a letter to pick by.
          if (!e.currentTarget.matches(":focus-visible")) e.currentTarget.blur();
        }}
      >
        {children}
      </select>
    </label>
  );
}
