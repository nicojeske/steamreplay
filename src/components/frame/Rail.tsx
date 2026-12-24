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
  disabled?: boolean;
  onClick: () => void;
};

/** The icon of a panel at the window's edge, lit while the panel is in sight. */
export function RailButton({ lit, side, ...button }: RailButtonProps) {
  return <IconButton {...button} active={lit} tooltipSide={side === "left" ? "right" : "left"} />;
}

/** A column of icons at the window's edge. */
export function Rail({ side, children }: { side: "left" | "right"; children: ReactNode }) {
  return (
    <nav className="rail" aria-label={`Panels at the ${side}`}>
      {children}
    </nav>
  );
}
