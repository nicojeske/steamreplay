import type { ButtonHTMLAttributes, ReactNode, Ref } from "react";
import type { ShortcutId } from "../../lib/shortcuts";
import { Tip } from "./Tooltip";

type Variant = "primary" | "secondary" | "ghost" | "danger";

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  size?: "sm" | "md" | "lg";
  icon?: ReactNode;
  ref?: Ref<HTMLButtonElement>;
};

export function Button({ variant = "secondary", size = "md", icon, className, children, type = "button", ...rest }: ButtonProps) {
  return (
    <button type={type} className={`btn btn-${variant} btn-${size} ${className ?? ""}`} {...rest}>
      {icon}
      {children}
    </button>
  );
}

type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  /** Accessible name and tooltip. */
  label: string;
  shortcut?: ShortcutId;
  /** Why it can't be used now: stands in the tooltip, and a click does nothing. Unlike with `disabled`, pointer and keyboard still reach it. */
  unavailable?: string;
  icon: ReactNode;
  variant?: "ghost" | "secondary" | "primary";
  size?: "sm" | "md" | "lg";
  /** Pressed state of a toggle. */
  active?: boolean;
  tooltipSide?: "top" | "bottom" | "left" | "right";
  ref?: Ref<HTMLButtonElement>;
};

/**
 * A square icon button with a tooltip. A mouse click does not move the focus, so Space keeps
 * playing the video instead of clicking the button again (keyboard focus via Tab still works).
 */
export function IconButton({
  label,
  shortcut,
  unavailable,
  icon,
  variant = "ghost",
  size = "md",
  active,
  tooltipSide,
  className,
  onMouseDown,
  onClick,
  type = "button",
  ...rest
}: IconButtonProps) {
  return (
    <Tip label={unavailable ? `${label}: ${unavailable}` : label} shortcut={shortcut} side={tooltipSide}>
      <button
        type={type}
        aria-label={label}
        aria-pressed={active}
        aria-disabled={unavailable !== undefined || undefined}
        className={`btn btn-icon btn-${variant} btn-${size} ${active ? "is-active" : ""} ${className ?? ""}`}
        onMouseDown={(e) => {
          e.preventDefault();
          onMouseDown?.(e);
        }}
        onClick={unavailable === undefined ? onClick : undefined}
        {...rest}
      >
        {icon}
      </button>
    </Tip>
  );
}
