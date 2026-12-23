import { useEffect, useMemo, useRef } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Check, ExternalLink, Merge, Sparkles, TriangleAlert, Upload, X } from "lucide-react";
import type { Gag, HighlightRecord, Segment, SessionDetail } from "../../bindings";
import { formatTimecode } from "../../lib/format";
import { shortcutKeys, useShortcut } from "../../lib/shortcuts";
import { arrangeHighlights, listedRecords, type ListRow } from "../../lib/gagList";
import {
  dropSegment,
  fireshareRowState,
  ignoreSelected,
  mergeSegments,
  uploadKept,
  selectedRecord,
  openApproveFor,
  inFlightOf,
  addToGag,
  selectHighlight,
  selectSegment,
  stepHighlight,
  takeOutOfGag,
  toggleGag,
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
import { Approve } from "../../proto/dialogs/ApproveForm";
import { usePlaces } from "../../proto/dialogs/state";
import { GagHeader } from "./GagHeader";
import { KIND_ICON } from "../editor/proto/shared";

const SORTS: { value: HighlightsSort; label: string }[] = [
  { value: "time", label: "Time" },
  { value: "rank", label: "Rank" },
];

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
  const rows = useMemo(
    () => (listing ? arrangeHighlights(listing.records, listing.gags, sort, showIgnored) : []),
    [listing, sort, showIgnored],
  );
  const collapsed = useHighlights((s) => s.collapsedGags);

  // The selected row stays in sight: on every selection, and when a decision or the sort moves it.
  const listRef = useRef<HTMLUListElement>(null);
  const selectedId = useHighlights((s) => s.selectedId);
  const selectionCount = useHighlights((s) => s.selectionCount);
  const layout = listedRecords(rows)
    .map((r) => `${r.id} ${r.status}`)
    .join();
  useEffect(() => {
    listRef.current?.querySelector("li.highlight.selected:not(.gag-header)")?.scrollIntoView({ block: "nearest" });
  }, [selectedId, selectionCount, layout]);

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
      <ul className="highlights" ref={listRef}>
        {rows.map((row) =>
          row.kind === "record" ? (
            <HighlightRow key={row.record.id} r={row.record} gameName={detail.summary.gameName} gags={state.listing.gags} />
          ) : (
            <GagRows
              key={row.gag.id}
              row={row}
              collapsed={collapsed.has(row.gag.id)}
              onToggle={() => toggleGag(row.gag.id)}
              gameName={detail.summary.gameName}
            />
          ),
        )}
      </ul>
    </div>
  );
}

/** A running gag's header, then its members under it (unless folded). */
function GagRows({
  row,
  collapsed,
  onToggle,
  gameName,
}: {
  row: Extract<ListRow, { kind: "gag" }>;
  collapsed: boolean;
  onToggle: () => void;
  gameName: string;
}) {
  return (
    <>
      <GagHeader row={row} collapsed={collapsed} onToggle={onToggle} gameName={gameName} />
      {!collapsed &&
        row.members.map((m) => <HighlightRow key={m.id} r={m} gameName={gameName} member={row.gag} />)}
    </>
  );
}

/**
 * A suggestion of the list. A member of a running gag (`member`) can be taken out of it; any other
 * record can be added to one of `gags` while it is selected. A pending one shows its actions only
 * then.
 */
function HighlightRow({ r, gameName, member, gags = [] }: { r: HighlightRecord; gameName: string; member?: Gag; gags?: readonly Gag[] }) {
  const KindIcon = KIND_ICON[r.kind];
  const selected = useIsSelected(r);
  const approving = useHighlights((s) => s.approvingId === r.id);
  const beside = usePlaces((s) => s.approve === "popover");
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
  const picking = useHighlights((s) => s.approvingId !== null);
  const idle = !inFlight && !approving;
  const pending = r.status === "suggested";
  // A pending row shows nothing until it is selected.
  const showActions = idle && (!pending || (selected && link !== null));
  const gagAction = member ? (
    <Button size="sm" variant="ghost" onClick={() => void takeOutOfGag(member, r)} title="Take it out of the running gag; it stays as it is">
      Take out
    </Button>
  ) : (
    selected &&
    gags.length > 0 && (
      <select
        className="select gag-picker"
        aria-label="Add to a running gag"
        value=""
        onChange={(e) => {
          const gag = gags.find((g) => g.id === e.target.value);
          if (gag) void addToGag(gag, r);
        }}
      >
        <option value="">Add to a gag…</option>
        {gags.map((g) => (
          <option key={g.id} value={g.id}>
            {g.title}
          </option>
        ))}
      </select>
    )
  );
  return (
    <li
      className={`highlight status-${r.status}${member ? " gag-member" : ""}${selected ? " selected" : ""}`}
      style={{ "--c": `var(--kind-${r.kind})` } as React.CSSProperties}
      tabIndex={0}
      aria-current={selected || undefined}
      onClick={() => selectHighlight(r)}
    >
      <div className="highlight-head">
        <KindIcon className="lk-kind" size={14} aria-hidden />
        <span className="highlight-kind">{r.kind}</span>
        <span className="highlight-rank num" title={`Rank ${r.rank} of 5`}>
          {"★".repeat(r.rank)}
        </span>
        <span className="highlight-status faint num">{r.status === "kept" && !inFlight && <Check className="lk-kept" size={12} aria-hidden />}{status}</span>
        <ReviewChip url={r.fireshareUrl} />
        <span className="spacer" />
        <SegmentRanges r={r} segments={segments} active={active} />
      </div>
      {approving && <Approve r={r} gameName={gameName} />}
      {(!approving || beside) && <div className="highlight-title">{r.title}</div>}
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
          {fireshare?.kind === "notOnFireshare" && (
            <span className="highlight-fireshare muted">{member ? "goes up with the gag video" : "not on Fireshare"}</span>
          )}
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
          {!pending && gagAction}
          {r.status === "kept" && (
            <Button size="sm" variant="ghost" onClick={() => void unapprove(r)} title="Ignore it again and delete its clip">
              Un-approve
            </Button>
          )}
          {r.status === "ignored" && (
            <Button
              size="sm"
              variant="ghost"
              disabled={!hasSelection && !selected}
              onClick={() => openApproveFor(r)}
              title={hasSelection ? "Keep it with the current selection as its range" : selected ? "Keep it with its range" : "Select a range first"}
            >
              Approve
            </Button>
          )}
        </div>
      )}
      {idle && pending && selected && (
        // The same as the keys do.
        <div className="highlight-actions highlight-decide" onClick={(e) => e.stopPropagation()}>
          <Button
            size="sm"
            variant="secondary"
            disabled={picking}
            onClick={() => openApproveFor(r)}
            title={hasSelection ? "Keep it with the current selection as its range" : "Keep it with its range"}
          >
            Approve <kbd className="kbd">{shortcutKeys("approveHighlight")}</kbd>
          </Button>
          <Button size="sm" variant="ghost" disabled={picking} onClick={() => ignoreSelected()} title="Ignore it">
            Ignore <kbd className="kbd">{shortcutKeys("ignoreHighlight")}</kbd>
          </Button>
          {gagAction}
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
