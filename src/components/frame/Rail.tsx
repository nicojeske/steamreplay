import type { ReactNode } from "react";
import type { ShortcutId } from "../../lib/shortcuts";
import { IconButton } from "../ui/Button";

type RailButtonProps = {
  /** The panel's name. */
  label: string;
  icon: ReactNode;
  /** Its panel is in sight. */
  lit: boolean;
  side: "left" | "right";
  shortcut?: ShortcutId;
  /** Why there is no such panel now. */
  unavailable?: string;
  /** A number on the icon, red for something that failed; `text` says what it counts. */
  badge?: { count: number; failed: boolean; text: string };
  onClick: () => void;
};

/** The icon of a panel at the window's edge, lit while the panel is in sight. */
export function RailButton({ lit, side, icon, badge, ...button }: RailButtonProps) {
  return (
    <IconButton
      {...button}
      icon={
        <>
          {icon}
          {badge && <span className={`rail-badge num ${badge.failed ? "is-failed" : ""}`}>{badge.count}</span>}
        </>
      }
      active={lit}
      aria-description={badge?.text}
      tooltipSide={side === "left" ? "right" : "left"}
    />
  );
}

/** A column of icons at the window's edge. */
export function Rail({ side, children }: { side: "left" | "right"; children: ReactNode }) {
  return (
    <nav className={`rail rail-${side}`} aria-label={`Panels at the ${side}`}>
      {children}
    </nav>
  );
}
