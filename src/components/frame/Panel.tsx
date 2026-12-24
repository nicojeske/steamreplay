import type { ReactElement, ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { Tabs } from "radix-ui";
import { IconButton } from "../ui/Button";

export type PanelTab<T extends string> = {
  value: T;
  label: string;
  /** Beside the label; a string can say what is counted. */
  count?: number | string;
  /** Shows a dot; the text says what it stands for. */
  dot?: string;
  disabled?: boolean;
  /** Stays mounted while another tab shows, so that its shortcuts work and it keeps its state. */
  keep?: boolean;
  content: ReactNode;
};

type Props<T extends string> = {
  /** The panel's accessible name. */
  label: string;
  /** At the left of the title line: a title, or tabs. With neither, `actions` or `fold` the panel has no title line. */
  title?: string;
  tabs?: { items: PanelTab<T>[]; value: T; onChange: (value: T) => void };
  /** At the right of the title line, also while the panel is folded. */
  actions?: ReactNode;
  /** The arrow at the end of the title line. Folded, only that line is left, no tab is active, and one that is picked unfolds the panel (by `onChange`). */
  fold?: { folded: boolean; onToggle: () => void };
  /** In px; without one the panel takes the room that is left. */
  height?: number;
  className?: string;
  children?: ReactNode;
};

/** A panel of the window: a title line or tabs, a body, and an arrow that folds it. A folded body stays mounted. */
export function Panel<T extends string = never>({ label, title, tabs, actions, fold, height, className = "", children }: Props<T>) {
  const folded = fold?.folded ?? false;
  const sized = height !== undefined && !folded;
  const panel: ReactElement = (
    <section
      className={`panel ${sized ? "is-sized" : ""} ${folded ? "is-folded" : ""} ${className}`}
      aria-label={label}
      style={sized ? { height } : undefined}
    >
      {(title || tabs || actions || fold) && (
        <header className="panel-head">
          {title && <h2 className="panel-title truncate">{title}</h2>}
          {tabs && (
            <Tabs.List className="panel-tabs" aria-label={label}>
              {tabs.items.map((t) => (
                <Tabs.Trigger key={t.value} className="tab" value={t.value} disabled={t.disabled}>
                  {t.label}
                  {t.count !== undefined && <span className="tab-count num">{t.count}</span>}
                  {t.dot && <span className="tab-dot" role="img" aria-label={t.dot} />}
                </Tabs.Trigger>
              ))}
            </Tabs.List>
          )}
          <span className="spacer" />
          {actions}
          {fold && (
            <IconButton
              label={folded ? "Unfold the panel" : "Fold the panel"}
              size="sm"
              icon={folded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              onClick={fold.onToggle}
            />
          )}
        </header>
      )}
      {tabs?.items.map((t) => (
        <Tabs.Content key={t.value} className="tab-panel" value={t.value} forceMount={t.keep || undefined}>
          {t.content}
        </Tabs.Content>
      ))}
      {children && (
        <div className="panel-body" hidden={folded}>
          {children}
        </div>
      )}
    </section>
  );
  if (!tabs) return panel;
  return (
    // Manual while folded: moving the focus over the tabs must not unfold the panel.
    <Tabs.Root asChild value={folded ? "" : tabs.value} onValueChange={(v) => tabs.onChange(v as T)} activationMode={folded ? "manual" : "automatic"}>
      {panel}
    </Tabs.Root>
  );
}
