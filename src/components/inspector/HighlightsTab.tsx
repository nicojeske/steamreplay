import { useMemo, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ExternalLink, Sparkles, TriangleAlert, Upload } from "lucide-react";
import type { Gag, HighlightRecord, SessionDetail } from "../../bindings";
import { formatTimecode } from "../../lib/format";
import { useShortcut } from "../../lib/shortcuts";
import { arrangeHighlights, type ListRow } from "../../lib/gagList";
import { outerBounds } from "../../lib/suggestions";
import {
  fireshareRowState,
  ignoreSelected,
  uploadKept,
  selectedRecord,
  openApproveFor,
  inFlightOf,
  addToGag,
  selectHighlight,
  stepHighlight,
  takeOutOfGag,
  unapprove,
  useHighlights,
  useIsSelected,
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
import { GagHeader } from "./GagHeader";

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
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) =>
    setCollapsed((c) => {
      const next = new Set(c);
      if (!next.delete(id)) next.add(id);
      return next;
    });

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
        {rows.map((row) =>
          row.kind === "record" ? (
            <HighlightRow key={row.record.id} r={row.record} gameName={detail.summary.gameName} gags={state.listing.gags} />
          ) : (
            <GagRows
              key={row.gag.id}
              row={row}
              collapsed={collapsed.has(row.gag.id)}
              onToggle={() => toggle(row.gag.id)}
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
 * record can be added to one of `gags`.
 */
function HighlightRow({ r, gameName, member, gags = [] }: { r: HighlightRecord; gameName: string; member?: Gag; gags?: readonly Gag[] }) {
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
  const bounds = outerBounds(r);
  const fireshare = fireshareRowState(r, connected);
  const link = fireshare && fireshare.kind !== "notOnFireshare" ? fireshare.url : null;
  const canAdd = !member && gags.length > 0;
  const showActions = !inFlight && !approving && (r.status !== "suggested" || link !== null || member !== undefined || canAdd);
  return (
    <li
      className={`highlight status-${r.status}${member ? " gag-member" : ""}${selected ? " selected" : ""}`}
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
        <span className="mono">
          {formatTimecode(bounds.startS)}–{formatTimecode(bounds.endS)}
        </span>
      </div>
      {approving ? <ApproveRow r={r} gameName={gameName} /> : <div className="highlight-title">{r.title}</div>}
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
          {member && (
            <Button size="sm" variant="ghost" onClick={() => void takeOutOfGag(member, r)} title="Take it out of the running gag; it stays as it is">
              Take out
            </Button>
          )}
          {canAdd && (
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
