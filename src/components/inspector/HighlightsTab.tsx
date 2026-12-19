import { useMemo } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ExternalLink, Merge, Sparkles, TriangleAlert, Upload, X } from "lucide-react";
import type { HighlightRecord, Segment, SessionDetail, Status } from "../../bindings";
import { formatTimecode } from "../../lib/format";
import { useShortcut } from "../../lib/shortcuts";
import { outerBounds } from "../../lib/suggestions";
import {
  dropSegment,
  fireshareRowState,
  ignoreSelected,
  mergeSegments,
  uploadKept,
  selectedRecord,
  openApproveFor,
  inFlightOf,
  selectHighlight,
  selectSegment,
  stepHighlight,
  unapprove,
  useActiveSegment,
  useHighlights,
  useIsSelected,
  useShownSegments,
} from "../../state/highlights";
import { isConfigured, useFireshare } from "../../state/fireshare";
import { toast } from "../../state/toasts";
import { useUi, type HighlightsSort } from "../../state/ui";
import { useView } from "../../state/view";
import { ReviewChip } from "../fireshare/ReviewChip";
import { Button } from "../ui/Button";
import { Segmented } from "../ui/Segmented";
import { EmptyState } from "../ui/misc";
import { ApproveRow } from "./ApproveRow";

const SORTS: { value: HighlightsSort; label: string }[] = [
  { value: "time", label: "Time" },
  { value: "rank", label: "Rank" },
];

const STATUS_ORDER: Record<Status, number> = { suggested: 0, kept: 1, ignored: 2 };

/** Pending first, then kept, then ignored; by time or by rank (best first, time within a rank). */
function arrange(records: HighlightRecord[], sort: HighlightsSort, showIgnored: boolean): HighlightRecord[] {
  return records
    .filter((r) => showIgnored || r.status !== "ignored")
    .sort(
      (a, b) =>
        STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || (sort === "rank" ? b.rank - a.rank : 0) ||
        outerBounds(a).startS - outerBounds(b).startS,
    );
}

/**
 * Claude's suggestions for the open recording and what became of them. `A` approves the selected
 * one with the current selection as its range, `X` ignores it.
 */
export function HighlightsTab({ detail }: { detail: SessionDetail }) {
  const id = detail.summary.id;
  const state = useHighlights((s) => (s.id === id ? s.state : null));
  const sort = useUi((s) => s.highlightsSort);
  const showIgnored = useUi((s) => s.highlightsShowIgnored);

  // While the approve picker is open its keys are its own.
  const picking = useHighlights((s) => s.approvingId !== null);
  useShortcut("nextHighlight", () => stepHighlight(1), !picking);
  useShortcut("prevHighlight", () => stepHighlight(-1), !picking);
  // A held key would ignore one suggestion after the other.
  useShortcut("ignoreHighlight", (e) => e.repeat || ignoreSelected(), !picking);
  useShortcut("approveHighlight", (e) => e.repeat || openApproveFor(selectedRecord()), !picking);

  const listing = state?.kind === "ready" ? state.listing : null;
  const rows = useMemo(() => (listing ? arrange([...listing.records], sort, showIgnored) : []), [listing, sort, showIgnored]);

  if (!state || state.kind === "loading") return <p className="muted highlights-note">Loading…</p>;
  if (state.kind === "error") {
    return (
      <EmptyState icon={<TriangleAlert size={22} />} title="Highlights could not be read" className="compact">
        <p className="muted break">{state.message}</p>
        <p className="muted">The file is left as it is.</p>
      </EmptyState>
    );
  }
  const { counts, gathered, records } = state.listing;
  if (records.length === 0) {
    return (
      <EmptyState icon={<Sparkles size={22} />} title={gathered ? "No suggestions" : "Not gathered yet"} className="compact">
        <p className="muted">
          {gathered
            ? "Claude looked at this recording and found nothing to suggest."
            : "Run /gather-highlights in Claude Code to get suggestions for this recording."}
        </p>
      </EmptyState>
    );
  }

  return (
    <div className="highlights-tab">
      <p className="highlights-counts num">
        {counts.suggested} pending · {counts.kept} kept · {counts.ignored} ignored
      </p>
      <div className="moments-controls">
        <label className="highlights-filter">
          <input
            type="checkbox"
            checked={showIgnored}
            onChange={(e) => useUi.getState().set({ highlightsShowIgnored: e.target.checked })}
          />
          Show ignored
        </label>
        <span className="spacer" />
        <Segmented label="Sort" size="sm" value={sort} options={SORTS} onChange={(s) => useUi.getState().set({ highlightsSort: s })} />
      </div>
      <ul className="highlights">
        {rows.map((r) => (
          <HighlightRow key={r.id} r={r} gameName={detail.summary.gameName} />
        ))}
      </ul>
    </div>
  );
}

function HighlightRow({ r, gameName }: { r: HighlightRecord; gameName: string }) {
  const selected = useIsSelected(r);
  const approving = useHighlights((s) => s.approvingId === r.id);
  const inFlight = useHighlights((s) => (s.id ? inFlightOf(s.inFlight, s.id, r.id) : undefined));
  const hasSelection = useView((s) => s.inS !== null && s.outS !== null);
  const connected = useFireshare((s) => isConfigured(s.config));
  const status = inFlight
    ? `${inFlight.phase}… ${Math.round(inFlight.fraction * 100)}%`
    : r.status === "suggested"
      ? "pending"
      : r.status;
  const segments = useShownSegments(r);
  const active = useActiveSegment(r);
  const fireshare = fireshareRowState(r, connected);
  const link = fireshare && fireshare.kind !== "notOnFireshare" ? fireshare.url : null;
  const showActions = !inFlight && !approving && (r.status !== "suggested" || link !== null);
  return (
    <li
      className={`highlight status-${r.status}${selected ? " selected" : ""}`}
      tabIndex={0}
      aria-current={selected || undefined}
      onClick={() => selectHighlight(r)}
    >
      <div className="highlight-head">
        <span className="highlight-kind">{r.kind}</span>
        <span className="highlight-rank num" title={`Rank ${r.rank} of 5`}>
          {"★".repeat(r.rank)}
        </span>
        <span className="highlight-status faint num">{status}</span>
        <ReviewChip url={r.fireshareUrl} />
        <span className="spacer" />
        <SegmentRanges r={r} segments={segments} active={active} />
      </div>
      {approving ? <ApproveRow r={r} gameName={gameName} /> : <div className="highlight-title">{r.title}</div>}
      {selected && !approving && !inFlight && r.status !== "kept" && segments.length > 1 && (
        <div className="highlight-actions" onClick={(e) => e.stopPropagation()}>
          {segments.map((s, i) => (
            <Button
              key={i}
              size="sm"
              variant="ghost"
              icon={<X size={14} />}
              onClick={() => dropSegment(r, i)}
              title={`Drop segment ${i + 1} (${formatTimecode(s.startS)}–${formatTimecode(s.endS)}); the others stay`}
            >
              Drop {i + 1}
            </Button>
          ))}
          <Button
            size="sm"
            variant="ghost"
            icon={<Merge size={14} />}
            onClick={() => mergeSegments(r)}
            title="Merge the segments into one continuous range, gaps included"
          >
            Merge
          </Button>
        </div>
      )}
      <div className="highlight-reason muted">{r.reason}</div>
      {r.quote && <blockquote className="highlight-quote">{r.quote}</blockquote>}
      {showActions && (
        <div className="highlight-actions" onClick={(e) => e.stopPropagation()}>
          {fireshare?.kind === "notOnFireshare" && <span className="highlight-fireshare muted">not on Fireshare</span>}
          {fireshare?.kind === "stillOnFireshare" && (
            <span className="highlight-fireshare muted" title="Undoing or un-approving doesn't delete the video on Fireshare">
              Still on Fireshare
            </span>
          )}
          {link && (
            <Button
              size="sm"
              variant="ghost"
              icon={<ExternalLink size={14} />}
              onClick={() => void openUrl(link).catch(toast.error)}
              title="Open it on Fireshare"
            >
              Open
            </Button>
          )}
          {fireshare?.kind === "notOnFireshare" && (
            <Button
              size="sm"
              variant="ghost"
              icon={<Upload size={14} />}
              onClick={() => uploadKept(r, gameName)}
              title="Upload it to Fireshare with its title and people"
            >
              Upload
            </Button>
          )}
          {r.status === "kept" && (
            <Button size="sm" variant="ghost" onClick={() => void unapprove(r)} title="Ignore it again and delete its clip">
              Un-approve
            </Button>
          )}
          {r.status === "ignored" && (
            <Button
              size="sm"
              variant="ghost"
              disabled={!hasSelection}
              onClick={() => openApproveFor(r)}
              title={hasSelection ? "Keep it with the current selection as its range" : "Select a range first"}
            >
              Approve
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * A row's time range: its segments joined by "+". Each segment of a record with several is a
 * button that makes it the in/out selection; the one that owns it is marked.
 */
function SegmentRanges({ r, segments, active }: { r: HighlightRecord; segments: readonly Segment[]; active: number | null }) {
  const range = (s: Segment) => `${formatTimecode(s.startS)}–${formatTimecode(s.endS)}`;
  if (segments.length === 1) return <span className="mono">{range(segments[0])}</span>;
  return (
    <span className="highlight-segments mono">
      {segments.map((s, i) => (
        <span key={i}>
          {i > 0 && " + "}
          <button
            type="button"
            className="highlight-segment"
            aria-pressed={active === i}
            title="Make this segment the in/out selection, to trim it"
            onClick={(e) => {
              e.stopPropagation();
              selectSegment(r, i);
            }}
          >
            {range(s)}
          </button>
        </span>
      ))}
    </span>
  );
}
