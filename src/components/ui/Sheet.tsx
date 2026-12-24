import { useEffect, type ReactNode, type RefObject } from "react";
import { Dialog } from "radix-ui";
import { BESIDE_APP } from "../../lib/shortcuts";
import { DialogHeader } from "./Modal";

type Props = {
  open: boolean;
  onClose: () => void;
  title: string;
  className?: string;
  children: ReactNode;
  /** Takes the focus on opening. */
  initialFocus: RefObject<HTMLElement | null>;
};

/**
 * A panel at the window's right edge, over the app but not in its way: nothing gets dark, and the app
 * and its shortcuts work while it is open. Only Esc and its × close it.
 */
export function Sheet({ open, onClose, title, className, children, initialFocus }: Props) {
  // The app's shortcuts act after a click into it, also where that click takes no focus.
  useEffect(() => {
    if (!open) return;
    const leave = (e: PointerEvent) => {
      const focused = document.querySelector<HTMLElement>(`[${BESIDE_APP}] :focus`);
      if (e.target instanceof Element && !e.target.closest(`[${BESIDE_APP}]`)) focused?.blur();
    };
    document.addEventListener("pointerdown", leave, true);
    return () => document.removeEventListener("pointerdown", leave, true);
  }, [open]);

  return (
    <Dialog.Root modal={false} open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Content
          className={`sheet ${className ?? ""}`}
          {...{ [BESIDE_APP]: "" }}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            initialFocus.current?.focus();
          }}
          onInteractOutside={(e) => e.preventDefault()}
          // Esc closes one thing at a time: what is open in the app doesn't get this one.
          onEscapeKeyDown={(e) => e.stopPropagation()}
        >
          <DialogHeader title={title} />
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
