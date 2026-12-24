import { useEffect, useRef } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ChevronDown, ExternalLink, Film, Pencil, Trash2, Upload } from "lucide-react";
import { formatPercent, formatTimecode } from "../../lib/format";
import type { Gag } from "../../bindings";
import type { ListRow } from "../../lib/gagList";
import { gagVideoView } from "../../lib/gagVideo";
import {
  deleteGag,
  endGagNaming,
  gagJobOf,
  ignoreRestOfGag,
  makeGagVideo,
  nameGag,
  selectGag,
  uploadGagVideo,
  useHighlights,
} from "../../state/highlights";
import { isConfigured, useFireshare } from "../../state/fireshare";
import { toast } from "../../state/toasts";
import { ClipActions } from "../PathActions";
import { Button, IconButton } from "../ui/Button";

/** The open name field of `gag`. Leaving it saves, `Enter` saves, `Esc` drops. */
function GagNameField({ gag }: { gag: Gag }) {
  const field = useRef<HTMLInputElement>(null);
  // An icon button leaves the focus where it is, but a press on one leaves the field all the same.
  useEffect(() => {
    const leave = (e: PointerEvent) => {
      if (e.target !== field.current) field.current?.blur();
    };
    document.addEventListener("pointerdown", leave, true);
    return () => document.removeEventListener("pointerdown", leave, true);
  }, []);
  return (
    <input
      ref={field}
      className="input gag-title-input"
      aria-label="Running gag title"
      defaultValue={gag.title}
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onBlur={(e) => void endGagNaming(gag, e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === "Escape") void endGagNaming(gag, null);
        if (e.key === "Enter") void endGagNaming(gag, e.currentTarget.value);
      }}
    />
  );
}

type GagRow = Extract<ListRow, { kind: "gag" }>;

/**
 * The header of a running gag in the Highlights list: title, reason (none on one
 * that a person started), kept/total members and, while it is selected, its actions. Clicking it selects it, which marks the gag's members on the
 * timeline lane; the chevron folds its members.
 * "Make video" joins the kept members' clips (and makes the video again when it is out of date);
 * once a video exists it can be played, found and copied, also when it is out of date, and uploaded
 * to Fireshare and opened there.
 */
export function GagHeader({
  row,
  collapsed,
  onToggle,
  gameName,
}: {
  row: GagRow;
  collapsed: boolean;
  onToggle: () => void;
  /** The recording's Steam game, whose Fireshare game an upload uses. */
  gameName: string;
}) {
  const { gag, kept, total, range, members } = row;
  const selected = useHighlights((s) => s.selectedGagId === gag.id);
  const naming = useHighlights((s) => s.namingGagId === gag.id);
  const pending = members.some((m) => m.status === "suggested");
  const stale = useHighlights((s) => s.state.kind === "ready" && s.state.listing.staleGagVideos.includes(gag.id));
  const job = useHighlights((s) => (s.id ? gagJobOf(s.gagJobs, s.id, gag.id) : undefined));
  const connected = useFireshare((s) => isConfigured(s.config));
  const video = gagVideoView(gag, kept, stale, connected);
  const { upload } = video;

  return (
    <li
      className={`highlight gag-header${selected ? " selected" : ""}`}
      tabIndex={0}
      aria-current={selected || undefined}
      onClick={() => selectGag(gag)}
    >
      <div className="highlight-head">
        {/* Not an IconButton: its tooltip trigger sets data-state="closed", which the chevron style reads as folded. */}
        <Button
          size="sm"
          variant="ghost"
          className="btn-icon"
          aria-label={collapsed ? "Show its members" : "Hide its members"}
          title={collapsed ? "Show its members" : "Hide its members"}
          aria-expanded={!collapsed}
          icon={<ChevronDown size={14} className="chevron" />}
          onClick={(e) => {
            e.stopPropagation();
            onToggle();
          }}
        />
        <span className="highlight-kind">Running gag</span>
        <span className="highlight-status faint num" title="Members kept of all members">
          {kept}/{total} kept
        </span>
        {range && (
          <span className="highlight-times num">
            {formatTimecode(range.startS)}–{formatTimecode(range.endS)}
          </span>
        )}
      </div>
      {naming ? (
        <GagNameField gag={gag} />
      ) : (
        <div className="highlight-title">{gag.title}</div>
      )}
      {gag.reason && <div className="highlight-reason muted">{gag.reason}</div>}
      {(job || video.note) && (
        <div className="highlight-fireshare muted num">
          {job
            ? `${job.phase === "making" ? "Making the video" : "Uploading the video"}… ${formatPercent(job.fraction)}`
            : video.note === "stale"
              ? "Video out of date: its members or their clips changed since it was made"
              : "Video made"}
        </div>
      )}
      {selected && (
        <div className="highlight-actions" onClick={(e) => e.stopPropagation()}>
          {gag.video && <ClipActions of={{ kind: "gag", id: gag.id }} title={gag.title} />}
          <IconButton label="Rename" size="sm" icon={<Pencil size={14} />} onClick={() => nameGag(gag)} />
          <Button
            size="sm"
            variant="ghost"
            disabled={!pending}
            onClick={() => void ignoreRestOfGag(gag)}
            title={pending ? "Ignore the members that are still pending" : "No member is pending"}
          >
            Ignore the rest
          </Button>
          <IconButton
            label="Delete the running gag (its members stay)"
            size="sm"
            icon={<Trash2 size={14} />}
            onClick={() => void deleteGag(gag)}
          />
          {upload?.kind === "open" && (
            <Button
              size="sm"
              variant="ghost"
              icon={<ExternalLink size={14} />}
              onClick={() => void openUrl(upload.url).catch(toast.error)}
              title="Open the video in Fireshare"
            >
              Open
            </Button>
          )}
          {upload?.kind === "upload" && (
            <Button
              size="sm"
              variant="ghost"
              icon={<Upload size={14} />}
              disabled={!!job}
              onClick={() => uploadGagVideo(gag, gameName)}
              title="Upload the video to Fireshare with the gag's title and the people of its kept members"
            >
              Upload
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            icon={<Film size={14} />}
            disabled={!video.canMake || !!job}
            onClick={() => makeGagVideo(gag)}
            title={video.makeTitle}
          >
            Make video
          </Button>
        </div>
      )}
    </li>
  );
}
