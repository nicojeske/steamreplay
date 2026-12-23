import type { CSSProperties, ReactNode, RefObject } from "react";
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
  /** PROTOTYPE (#150): no dark layer; the rest stays usable. */
  sheet?: boolean;
  clear?: boolean;
  style?: CSSProperties;
};

/** The top bar moves the window, toasts have buttons, and the yellow bar is not part of the app. */
const keepsOpen = (e: { target: EventTarget | null; preventDefault: () => void; detail?: { originalEvent?: Event } }) => {
  const t = (e.detail?.originalEvent?.target ?? e.target) as Element | null;
  if (t?.closest?.(".pl-top, .toasts, .pl-switcher")) e.preventDefault();
};

/** A centred modal dialog. Esc and a click outside close it. */
export function Modal({ open, onClose, title, description, className, children, initialFocus, sheet, clear, style }: Props) {
  return (
    <Dialog.Root modal={!sheet} open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        {!sheet && <Dialog.Overlay className={`modal-overlay ${clear ? "is-clear" : ""}`} />}
        <Dialog.Content
          className={`modal ${className ?? ""}`}
          style={style}
          onInteractOutside={(e) => (sheet ? e.preventDefault() : keepsOpen(e))}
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
