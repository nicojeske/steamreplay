import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { layerOpen } from "../../lib/shortcuts";
import { closeFloating } from "../../state/panels";
import { IconButton } from "../ui/Button";

/** A click there isn't one beside the panel: its icon closes it by itself, and the others stand on top of it. */
const KEEPS_OPEN = '.rail-left, .toasts, [role="dialog"]';

type Props = {
  /** The panel's name. */
  name: string;
  /** The panel: `actions` go into its title line, `className` onto it. */
  children: (look: { actions: ReactNode; className: string }) => ReactNode;
};

/**
 * A panel of the left column over the rest of the window, from the rail to the status bar. A click
 * beside it, Esc and its × close it; picking a recording or a clip does too (`openRecording`,
 * `openClipEditor`). What is open on top of it goes first: a dialog, a popover, a menu.
 */
export function Floating({ name, children }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const { target } = e;
      if (!(target instanceof Element) || layerOpen({ besideApp: false })) return;
      if (!ref.current?.contains(target) && !target.closest(KEEPS_OPEN)) closeFloating();
    };
    // Before the app's shortcuts, which would clear the selection or close the clip, and also from a field.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing || layerOpen()) return;
      // A search is cleared first.
      if (e.target instanceof HTMLInputElement && e.target.value !== "" && ref.current?.contains(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      closeFloating();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, []);
  return (
    <div className="floating" ref={ref}>
      {children({
        className: "is-floating",
        actions: <IconButton label={`Close ${name}`} size="sm" tooltipSide="bottom" icon={<X size={14} />} onClick={closeFloating} />,
      })}
    </div>
  );
}
