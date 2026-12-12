import { useEffect, useMemo, useState } from "react";
import { Sparkles, TriangleAlert } from "lucide-react";
import type { Record as Highlight, SessionDetail, Status } from "../../bindings";
import { formatTimecode } from "../../lib/format";
import { useShortcut } from "../../lib/shortcuts";
import {
  cancelApprove,
  confirmApprove,
  ignoreSelected,
  openApprove,
  openApproveFor,
  savingKey,
  selectHighlight,
  stepHighlight,
  unapprove,
  useHighlights,
  useIsSelected,
} from "../../state/highlights";
import { useUi, type HighlightsSort } from "../../state/ui";
import { useView } from "../../state/view";
import { Button } from "../ui/Button";
import { Segmented } from "../ui/Segmented";
import { EmptyState } from "../ui/misc";

const SORTS: { value: HighlightsSort; label: string }[] = [
  { value: "time", label: "Time" },
  { value: "rank", label: "Rank" },
];

const STATUS_ORDER: Record<Status, number> = { suggested: 0, kept: 1, ignored: 2 };

/** Pending first, then kept, then ignored; by time or by rank (best first, time within a rank). */
function arrange(records: Highlight[], sort: HighlightsSort, showIgnored: boolean): Highlight[] {
  return records
    .filter((r) => showIgnored || r.status !== "ignored")
    .sort(
      (a, b) =>
        STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || (sort === "rank" ? b.rank - a.rank : 0) || a.startS - b.startS,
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

  useShortcut("nextHighlight", () => stepHighlight(1));
  useShortcut("prevHighlight", () => stepHighlight(-1));
  // A held key would ignore one suggestion after the other.
  useShortcut("ignoreHighlight", (e) => e.repeat || ignoreSelected());
  useShortcut("approveHighlight", (e) => e.repeat || openApprove());

  // Read when the recording is opened and whenever the window is focused again, so a gather run
  // that finished meanwhile shows up.
  useEffect(() => {
    const load = () => void useHighlights.getState().load(id);
    load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [id]);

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
          <HighlightRow key={r.id} r={r} />
        ))}
      </ul>
    </div>
  );
}

function HighlightRow({ r }: { r: Highlight }) {
  const selected = useIsSelected(r);
  const approving = useHighlights((s) => s.approvingId === r.id);
  const saving = useHighlights((s) => (s.id ? s.saving[savingKey(s.id, r.id)] : undefined));
  const hasSelection = useView((s) => s.inS !== null && s.outS !== null);
  const status =
    saving !== undefined ? `saving… ${Math.round(saving * 100)}%` : r.status === "suggested" ? "pending" : r.status;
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
        <span className="spacer" />
        <span className="mono">
          {formatTimecode(r.startS)}–{formatTimecode(r.endS)}
        </span>
      </div>
      {approving ? <ApproveRow r={r} /> : <div className="highlight-title">{r.title}</div>}
      <div className="highlight-reason muted">{r.reason}</div>
      {r.quote && <blockquote className="highlight-quote">{r.quote}</blockquote>}
      {saving === undefined && !approving && r.status !== "suggested" && (
        <div className="highlight-actions" onClick={(e) => e.stopPropagation()}>
          {r.status === "kept" ? (
            <Button size="sm" variant="ghost" onClick={() => void unapprove(r)} title="Ignore it again and delete its clip">
              Un-approve
            </Button>
          ) : (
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

/** The title to keep, pre-filled with Claude's and focused. Enter approves, Esc cancels. */
function ApproveRow({ r }: { r: Highlight }) {
  const [title, setTitle] = useState(r.title);
  return (
    <form
      className="highlight-approve"
      onClick={(e) => e.stopPropagation()}
      onSubmit={(e) => {
        e.preventDefault();
        confirmApprove(r, title);
      }}
    >
      <input
        className="input"
        aria-label="Highlight title"
        autoFocus
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            cancelApprove();
          }
        }}
      />
      <span className="faint">Enter keeps it with the selection · Esc cancels</span>
    </form>
  );
}
