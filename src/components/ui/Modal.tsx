import { useRef, type ReactNode, type RefObject } from "react";
import { Dialog } from "radix-ui";
import { X } from "lucide-react";
import { IconButton } from "./Button";

type Props = {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: string;
  className?: string;
  children: ReactNode;
  /** Takes the focus on opening instead of the dialog itself. */
  initialFocus?: RefObject<HTMLElement | null>;
  /** Asked on closing: the focus goes back to where it was on opening. A dialog without a trigger of its own drops it. */
  returnFocus?: () => boolean;
  /** A click on the dark layer doesn't close it either, only Esc and its buttons do. */
  keepOnOutsideClick?: boolean;
};

/** What stays usable beside a dialog, so that a click there doesn't close it: the window's title bar and the toasts. */
const USABLE = ".topbar, .toasts";

/** Radix asks only after the click, when a toast may have taken itself away; the dark layer never does. */
const leavesOpen = (target: EventTarget | null) => target instanceof Element && (!target.isConnected || target.closest(USABLE) !== null);

/**
 * A modal dialog, centred below the top bar, which still moves and closes the window. Esc and, unless
 * `keepOnOutsideClick`, a click on the dark layer close it.
 */
export function Modal({ open, onClose, title, description, className, children, initialFocus, returnFocus, keepOnOutsideClick }: Props) {
  const focusedBefore = useRef<Element | null>(null);
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        {/* A click that doesn't close must not take the focus out of the dialog either. */}
        <Dialog.Overlay className="modal-overlay" onMouseDown={keepOnOutsideClick ? (e) => e.preventDefault() : undefined} />
        <Dialog.Content
          className={`modal ${className ?? ""}`}
          onPointerDownOutside={(e) => {
            if (keepOnOutsideClick || leavesOpen(e.detail.originalEvent.target)) e.preventDefault();
          }}
          // Focus the dialog itself, not the close button (its tooltip would pop up at once).
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            focusedBefore.current = document.activeElement;
            (initialFocus?.current ?? (e.currentTarget as HTMLElement)).focus();
          }}
          onCloseAutoFocus={(e) => {
            const to = focusedBefore.current;
            if (!returnFocus?.() || !(to instanceof HTMLElement)) return;
            e.preventDefault();
            to.focus();
          }}
        >
          <DialogHeader title={title} description={description} />
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** The title line of a dialog or a sheet, with its ×. */
export function DialogHeader({ title, description }: { title: ReactNode; description?: string }) {
  return (
    <>
      <header className="modal-header">
        <Dialog.Title className="modal-title">{title}</Dialog.Title>
        <Dialog.Close asChild>
          <IconButton label="Close" icon={<X size={16} />} />
        </Dialog.Close>
      </header>
      <Dialog.Description className="sr-only">{description ?? (typeof title === "string" ? title : "")}</Dialog.Description>
    </>
  );
}
