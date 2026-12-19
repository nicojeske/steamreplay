import { useState } from "react";
import { ChevronDown, Film, Pencil, Trash2 } from "lucide-react";
import { formatTimecode } from "../../lib/format";
import type { ListRow } from "../../lib/gagList";
import { deleteGag, ignoreRestOfGag, renameGag, selectGag, useHighlights } from "../../state/highlights";
import { Button, IconButton } from "../ui/Button";

type GagRow = Extract<ListRow, { kind: "gag" }>;

/**
 * The header of a running gag in the Highlights list: title, reason, kept/total members and its
 * actions. Clicking it marks the gag's members on the timeline lane; the chevron folds its members.
 * "Make video" waits for the gag video.
 */
export function GagHeader({ row, collapsed, onToggle }: { row: GagRow; collapsed: boolean; onToggle: () => void }) {
  const { gag, kept, total, range, members } = row;
  const selected = useHighlights((s) => s.selectedGagId === gag.id);
  const [renaming, setRenaming] = useState(false);
  const pending = members.some((m) => m.status === "suggested");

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
        <span className="spacer" />
        {range && (
          <span className="mono">
            {formatTimecode(range.startS)}–{formatTimecode(range.endS)}
          </span>
        )}
      </div>
      {renaming ? (
        <input
          className="input gag-title-input"
          aria-label="Running gag title"
          defaultValue={gag.title}
          autoFocus
          onClick={(e) => e.stopPropagation()}
          onBlur={() => setRenaming(false)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setRenaming(false);
            if (e.key === "Enter") {
              void renameGag(gag, e.currentTarget.value);
              setRenaming(false);
            }
          }}
        />
      ) : (
        <div className="highlight-title">{gag.title}</div>
      )}
      <div className="highlight-reason muted">{gag.reason}</div>
      <div className="highlight-actions" onClick={(e) => e.stopPropagation()}>
        <IconButton label="Rename" size="sm" icon={<Pencil size={14} />} onClick={() => setRenaming(true)} />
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
        <Button size="sm" variant="secondary" icon={<Film size={14} />} disabled title="Making a video of a running gag comes later">
          Make video
        </Button>
      </div>
    </li>
  );
}
