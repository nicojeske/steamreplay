import { useMemo, useRef, useState } from "react";
import { ChevronDown, Search, X } from "lucide-react";
import type { SessionSummary, StatusCounts } from "../../bindings";
import { settingsAppId } from "../../lib/appId";
import { formatBytes, formatDuration, formatRelativeDate } from "../../lib/format";
import { isShortAndIdle, matchesSearch, pendingKeptText } from "../../lib/library";
import { useClipEditor } from "../../state/clipEditor";
import { useHighlightCounts } from "../../state/highlightCounts";
import { useUi, type KindFilter } from "../../state/ui";
import { Segmented } from "../ui/Segmented";
import { Badge } from "../ui/misc";
import { LoadFailed } from "../ui/states";
import { Thumbnail } from "./Thumbnail";

type Props = {
  /** `null` while the first list loads. */
  sessions: readonly SessionSummary[] | null;
  /** Why there is no list. */
  error: string | null;
  onRetry: () => void;
  selectedId: string | null;
  onSelect: (id: string) => void;
};

type Group = { appId: string; game: string; sessions: SessionSummary[]; bytes: number };

/** Groups by game. Sessions arrive newest first, so groups are ordered by their newest session. */
function groupByGame(sessions: SessionSummary[]): Group[] {
  const groups = new Map<string, Group>();
  for (const s of sessions) {
    let g = groups.get(s.appId);
    if (!g) {
      g = { appId: s.appId, game: s.gameName, sessions: [], bytes: 0 };
      groups.set(s.appId, g);
    }
    g.sessions.push(s);
    g.bytes += s.sizeBytes;
  }
  return [...groups.values()];
}

const KINDS: { value: KindFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "background", label: "Recordings" },
  { value: "clip", label: "Clips" },
];

/** The recordings and clips of all accounts, grouped by game, with search and a kind filter. */
export function Library({ sessions, error, onRetry, selectedId, onSelect }: Props) {
  const [query, setQuery] = useState("");
  const kind = useUi((s) => s.kindFilter);
  const collapsed = useUi((s) => s.collapsedGames);
  const toggleGame = useUi((s) => s.toggleGame);
  const hideShort = useUi((s) => s.hideShort);
  const counts = useHighlightCounts((s) => s.counts);
  /** An open clip is on screen in place of the recording, which is marked again once it closes. */
  const clipOpen = useClipEditor((s) => s.entry !== null);
  const listRef = useRef<HTMLDivElement>(null);

  const { groups, shortCount } = useMemo(() => {
    const now = new Date();
    const filtered = (sessions ?? []).filter((s) => (kind === "all" || s.kind === kind) && matchesSearch(s, query, now));
    const short = new Set(filtered.filter((s) => isShortAndIdle(s, selectedId, counts[s.id])));
    return { groups: groupByGame(hideShort ? filtered.filter((s) => !short.has(s)) : filtered), shortCount: short.size };
  }, [sessions, query, kind, selectedId, counts, hideShort]);

  // Searching opens every group, so matches are not hidden.
  const isOpen = (g: Group) => query.trim() !== "" || !collapsed.includes(settingsAppId(g.appId));
  const visible = groups.flatMap((g) => (isOpen(g) ? g.sessions : []));
  const focusId = visible.some((s) => s.id === selectedId) ? selectedId : visible[0]?.id;

  /** ↑/↓/Home/End move through the visible cards and open the recording. */
  const onKeyDown = (e: React.KeyboardEvent) => {
    const keys = ["ArrowDown", "ArrowUp", "Home", "End"];
    const target = e.target;
    if (!keys.includes(e.key) || !(target instanceof HTMLElement) || !target.matches(".session-card")) return;
    e.preventDefault();
    const i = visible.findIndex((s) => s.id === target.dataset.id);
    const next =
      e.key === "Home" ? 0 : e.key === "End" ? visible.length - 1 : Math.min(Math.max(i + (e.key === "ArrowDown" ? 1 : -1), 0), visible.length - 1);
    const s = visible[next];
    if (!s) return;
    onSelect(s.id);
    listRef.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(s.id)}"]`)?.focus();
  };

  return (
    <div className="library">
      <div className="library-controls">
        <div className="search">
          <Search size={15} aria-hidden />
          <input
            type="search"
            placeholder="Search games and dates"
            value={query}
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setQuery("")}
            aria-label="Search games and dates"
          />
          {query && (
            <button type="button" className="search-clear" aria-label="Clear search" onClick={() => setQuery("")}>
              <X size={14} />
            </button>
          )}
        </div>
        <Segmented label="Kind" size="sm" value={kind} options={KINDS} onChange={(k) => useUi.getState().set({ kindFilter: k })} />
      </div>

      {shortCount > 0 && (
        <p className="library-short muted">
          {shortCount} under 1 min {hideShort ? "hidden" : "shown"} ·{" "}
          <button type="button" className="link-button" onClick={() => useUi.getState().set({ hideShort: !hideShort })}>
            {hideShort ? "Show" : "Hide"}
          </button>
        </p>
      )}

      <div className="library-list" ref={listRef} role="listbox" aria-label="Recordings" onKeyDown={onKeyDown}>
        {error !== null && <LoadFailed title="Recordings could not be read" message={error} onRetry={onRetry} className="compact" />}
        {sessions === null &&
          error === null &&
          Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="session-card skeleton late" aria-hidden>
              <span className="thumb" />
              <span className="skeleton-lines">
                <span />
                <span />
              </span>
            </div>
          ))}
        {sessions !== null && groups.length === 0 && !(hideShort && shortCount > 0) && <p className="library-empty muted">{sessions.length === 0 ? "No recordings" : "No recordings match."}</p>}
        {groups.map((g) => {
          const open = isOpen(g);
          return (
            <section key={g.appId} className="game-group" role="presentation">
              <button type="button" className="game-header" aria-expanded={open} onClick={() => toggleGame(g.appId)}>
                <ChevronDown size={14} className="chevron" aria-hidden />
                <span className="game-name truncate">{g.game}</span>
                <span className="game-meta">
                  {g.sessions.length} · {formatBytes(g.bytes)}
                </span>
              </button>
              {open &&
                g.sessions.map((s) => (
                  <SessionCard key={s.id} s={s} counts={counts[s.id]} selected={!clipOpen && s.id === selectedId} tabbable={s.id === focusId} onSelect={onSelect} />
                ))}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function SessionCard({
  s,
  counts,
  selected,
  tabbable,
  onSelect,
}: {
  s: SessionSummary;
  counts: StatusCounts | undefined;
  selected: boolean;
  tabbable: boolean;
  onSelect: (id: string) => void;
}) {
  const empty = s.durationS === 0;
  const waiting = pendingKeptText(counts);
  return (
    <div
      className={`session-card ${selected ? "selected" : ""}`}
      role="option"
      aria-selected={selected}
      tabIndex={tabbable ? 0 : -1}
      data-id={s.id}
      data-row
      onClick={() => onSelect(s.id)}
      onKeyDown={(e) => {
        // Ctrl+Enter is the clip editor's Next clip (`shortcuts.ts`).
        if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
          e.preventDefault();
          onSelect(s.id);
        }
      }}
    >
      <Thumbnail id={s.id} empty={empty} />
      <span className="card-text">
        <span className="card-title">
          <span className="truncate">{formatRelativeDate(s.startedAt)}</span>
        </span>
        <span className="card-meta card-facts">
          <span title="Length">{formatDuration(s.durationS)}</span>
          {s.markerCount > 0 && <span title="Markers">◆ {s.markerCount}</span>}
          <span className="card-size" title="Size on disk">{formatBytes(s.sizeBytes)}</span>
          {s.kind === "clip" && <Badge tone="clip">Clip</Badge>}
          {empty && <Badge tone="warn">Empty</Badge>}
        </span>
        {waiting && <span className="card-meta">{waiting}</span>}
      </span>
    </div>
  );
}
