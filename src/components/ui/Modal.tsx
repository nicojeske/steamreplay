import type { ReactNode, RefObject } from "react";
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
  /** A click outside doesn't close it, only Esc and its buttons do. */
  keepOnOutsideClick?: boolean;
};

/** A centred modal dialog. Esc and, unless `keepOnOutsideClick`, a click outside close it. */
export function Modal({ open, onClose, title, description, className, children, initialFocus, keepOnOutsideClick }: Props) {
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        {/* A click that doesn't close must not take the focus out of the dialog either. */}
        <Dialog.Overlay className="modal-overlay" onMouseDown={keepOnOutsideClick ? (e) => e.preventDefault() : undefined} />
        <Dialog.Content
          className={`modal ${className ?? ""}`}
          onPointerDownOutside={keepOnOutsideClick ? (e) => e.preventDefault() : undefined}
          // Focus the dialog itself, not the close button (its tooltip would pop up at once).
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            (initialFocus?.current ?? (e.currentTarget as HTMLElement)).focus();
          }}
        >
          <header className="modal-header">
            <Dialog.Title className="modal-title">{title}</Dialog.Title>
            <Dialog.Close asChild>
              <IconButton label="Close" icon={<X size={18} />} />
            </Dialog.Close>
          </header>
          <Dialog.Description className="sr-only">{description ?? (typeof title === "string" ? title : "")}</Dialog.Description>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
