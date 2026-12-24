import type { CSSProperties } from "react";
import type { Tag } from "../../bindings";

/** The server's tags as chips to tick, each with a dot in its colour; the first nine show their number key. */
export function PeopleChips({
  tags,
  selected,
  onToggle,
  tabbable = true,
}: {
  tags: readonly Tag[];
  selected: readonly string[];
  onToggle: (name: string) => void;
  /** `false`: Tab passes the chips by. */
  tabbable?: boolean;
}) {
  return (
    <div className="tag-chips">
      {tags.map((t, i) => {
        const on = selected.includes(t.name);
        return (
          <button
            key={t.id}
            type="button"
            tabIndex={tabbable ? undefined : -1}
            className={`tag-chip${on ? " is-on" : ""}`}
            style={{ "--tag": t.color ?? "var(--muted)" } as CSSProperties}
            aria-pressed={on}
            onClick={() => onToggle(t.name)}
          >
            {t.name}
            {i < 9 && <span className="tag-num num">{i + 1}</span>}
          </button>
        );
      })}
    </div>
  );
}
