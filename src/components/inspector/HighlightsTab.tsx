import { useEffect, useMemo, useRef, type CSSProperties } from "react";
import { Check, ExternalLink, Merge, RotateCcw, Sparkles, Upload, X } from "lucide-react";
import type { Gag, HighlightRecord, Segment, SessionDetail } from "../../bindings";
import { formatPercent, formatTimecode } from "../../lib/format";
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
  restoreSegments,
  retryHighlights,
  inFlightOf,
  isChanged,
  addToGag,
  selectHighlight,
  selectSegment,
  startGag,
  stepHighlight,
  takeOutOfGag,
  toggleGag,
  unapprove,
  useActiveSegment,
  useHighlights,
  useIsChanged,
  useIsSelected,
  useShownSegments,
} from "../../state/highlights";
import { isConfigured, useFireshare } from "../../state/fireshare";
import { openLink } from "../../state/links";
import { useUi, type HighlightsSort } from "../../state/ui";
import { useView } from "../../state/view";
import { ReviewChip } from "../fireshare/ReviewChip";
import { ClipActions } from "../PathActions";
import { Button } from "../ui/Button";
import { KIND_ICON, kindColour } from "../ui/kinds";
import { Segmented } from "../ui/Segmented";
import { EmptyState } from "../ui/misc";
import { Loading, LoadFailed } from "../ui/states";
import { ApproveRow } from "./ApproveRow";
import { GagHeader } from "./GagHeader";

/** The gag picker's choice that starts one; no gag has it as its id. */
const NEW_GAG = "new gag";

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

  // The selected row stays in sight: on every selection, when a decision or the sort moves it, when an edit adds "Original range" to it,
  // and when the closed column opens. So does a gag header, which gets its buttons when it is selected and more with its video.
  const listRef = useRef<HTMLUListElement>(null);
  const selectedId = useHighlights((s) => s.selectedId);
  const selectedGagId = useHighlights((s) => s.selectedGagId);
  const selectionCount = useHighlights((s) => s.selectionCount);
  const columnOpen = useUi((s) => s.rightOpen);
  const layout = listedRecords(rows)
    .map((r) => `${r.id} ${r.status}`)
    .join();
  const selectedChanged = useHighlights(() => {
    const r = selectedRecord();
    return r !== undefined && isChanged(r);
  });
  const selectedGagVideo = listing?.gags.find((g) => g.id === selectedGagId)?.video;
  useEffect(() => {
    listRef.current?.querySelector("li.highlight.selected:not(.gag-header)")?.scrollIntoView({ block: "nearest" });
  }, [selectedId, selectionCount, layout, columnOpen, selectedChanged]);
  useEffect(() => {
    if (selectedGagId !== null) listRef.current?.querySelector("li.gag-header.selected")?.scrollIntoView({ block: "nearest" });
  }, [selectedGagId, selectedGagVideo]);

  if (!state || state.kind === "loading") return <Loading />;
  if (state.kind === "error") {
    return <LoadFailed title="Highlights could not be read" message={`${state.message}. The file is left as it is.`} onRetry={retryHighlights} className="compact" />;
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

  const allIgnored = !showIgnored && counts.ignored === records.length;
  const setShowIgnored = (show: boolean) => useUi.getState().set({ highlightsShowIgnored: show });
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
            onChange={(e) => setShowIgnored(e.target.checked)}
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
      {allIgnored && (
        <p className="highlights-ignored muted">
          {records.length === 1 ? "The only one is ignored" : `All ${records.length} are ignored`}
          <Button size="sm" variant="secondary" onClick={() => setShowIgnored(true)}>
            Show
          </Button>
        </p>
      )}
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
 * record can be added to one of `gags` or start a new one. Its buttons, and whether it is on Fireshare, show only while
 * it is selected.
 */
function HighlightRow({ r, gameName, member, gags = [] }: { r: HighlightRecord; gameName: string; member?: Gag; gags?: readonly Gag[] }) {
  const KindIcon = KIND_ICON[r.kind];
  const selected = useIsSelected(r);
  const approving = useHighlights((s) => s.approvingId === r.id);
  const inFlight = useHighlights((s) => (s.id ? inFlightOf(s.inFlight, s.id, r.id) : undefined));
  const hasSelection = useView((s) => s.inS !== null && s.outS !== null);
  const connected = useFireshare((s) => isConfigured(s.config));
  const status = inFlight
    ? `${inFlight.phase}… ${formatPercent(inFlight.fraction)}`
    : r.status === "suggested"
      ? "pending"
      : r.status;
  const segments = useShownSegments(r);
  const active = useActiveSegment(r);
  const changed = useIsChanged(r);
  const fireshare = fireshareRowState(r, connected);
  const link = fireshare && fireshare.kind !== "notOnFireshare" ? fireshare.url : null;
  const picking = useHighlights((s) => s.approvingId !== null);
  const idle = !inFlight && !approving;
  const pending = r.status === "suggested";
  const showActions = selected && idle && (!pending || link !== null);
  const clipActions = r.status === "kept" && <ClipActions of={{ kind: "highlight", id: r.id }} title={r.title} />;
  const gagAction = member ? (
    <Button size="sm" variant="ghost" onClick={() => void takeOutOfGag(member, r)} title="Take it out of the running gag; it stays as it is">
      Take out
    </Button>
  ) : (
    <select
      className="select gag-picker"
      aria-label="Add to a running gag"
      value=""
      onChange={(e) => {
        const gag = gags.find((g) => g.id === e.target.value);
        if (gag) void addToGag(gag, r);
        else if (e.target.value === NEW_GAG) void startGag(r);
      }}
    >
      <option value="">Add to a gag…</option>
      {gags.map((g) => (
        <option key={g.id} value={g.id}>
          {g.title}
        </option>
      ))}
      <option value={NEW_GAG}>New gag…</option>
    </select>
  );
  return (
    <li
      className={`highlight status-${r.status}${member ? " gag-member" : ""}${selected ? " selected" : ""}`}
      style={{ "--kind": kindColour(r.kind) } as CSSProperties}
      tabIndex={0}
      aria-current={selected || undefined}
      onClick={() => selectHighlight(r)}
    >
      <div className="highlight-head">
        <KindIcon className="highlight-icon" size={14} aria-hidden />
        <span className="highlight-kind">{r.kind}</span>
        <span className="highlight-rank num" title={`Rank ${r.rank} of 5`}>
          {"★".repeat(r.rank)}
        </span>
        <span className="highlight-status faint num">
          {r.status === "kept" && !inFlight && <Check className="highlight-check" size={12} aria-hidden />}
          {status}
        </span>
        {changed && (
          <span className="highlight-changed" title="Its range is no longer the one Claude suggested">
            changed
          </span>
        )}
        <ReviewChip url={r.fireshareUrl} />
        <SegmentRanges r={r} segments={segments} active={active} />
      </div>
      {approving ? <ApproveRow r={r} gameName={gameName} /> : <div className="highlight-title">{r.title}</div>}
      {selected && idle && r.status !== "kept" && (segments.length > 1 || changed) && (
        <div className="highlight-actions" onClick={(e) => e.stopPropagation()}>
          {segments.length > 1 && (
            <>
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
            </>
          )}
          {changed && (
            <Button
              size="sm"
              variant="ghost"
              icon={<RotateCcw size={14} />}
              onClick={() => restoreSegments(r)}
              title={`Back to the range Claude suggested; ${shortcutKeys("undoCut")} takes it back`}
            >
              Original range
            </Button>
          )}
        </div>
      )}
      {!approving && <div className="highlight-reason muted">{r.reason}</div>}
      {!approving && r.quote && <blockquote className="highlight-quote">{r.quote}</blockquote>}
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
          {clipActions}
          {link && (
            <Button
              size="sm"
              variant="ghost"
              icon={<ExternalLink size={14} />}
              onClick={() => void openLink(link)}
              title="Open it in Fireshare"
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
              onClick={() => openApproveFor(r)}
              title={hasSelection ? "Keep it with the current selection as its range" : "Keep it with its range"}
            >
              Approve
            </Button>
          )}
        </div>
      )}
      {selected && inFlight && clipActions && (
        // Its clip is there while it uploads.
        <div className="highlight-actions" onClick={(e) => e.stopPropagation()}>
          {clipActions}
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
  if (segments.length === 1) return <span className="highlight-times num">{range(segments[0])}</span>;
  return (
    <span className="highlight-times highlight-segments num">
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
