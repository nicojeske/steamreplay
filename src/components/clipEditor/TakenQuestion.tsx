import { useRef, useState } from "react";
import { areReviewing } from "../../lib/reviewQueue";
import { answerTaken, useClipEditor } from "../../state/clipEditor";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";

/** The question before a clip opens that others have open (see `openClipEditor`). Mounted once, with the app. */
export function TakenQuestion() {
  const question = useClipEditor((s) => s.taken);
  const cancel = useRef<HTMLButtonElement>(null);
  /** The clip opens; the editor takes the focus then. */
  const opened = useRef(false);
  const answer = (open: boolean) => {
    opened.current = open;
    answerTaken(open);
  };
  // Kept while the dialog closes, so it doesn't empty as it goes.
  const [shown, setShown] = useState(question);
  if (question && question !== shown) setShown(question);

  // The second click of a double-click on the clip lands outside: it must not cancel.
  return (
    <Modal
      open={question !== null}
      onClose={() => answer(false)}
      title={shown ? `${areReviewing(shown.names)} this clip` : ""}
      className="confirm-modal"
      initialFocus={cancel}
      returnFocus={() => !opened.current}
      keepOnOutsideClick
    >
      {/* An Enter still held from the clip's row repeats into the focused button: only a new press answers. */}
      <div onKeyDown={(e) => e.key === "Enter" && e.repeat && e.preventDefault()}>
        <p className="break-words">You can open “{shown?.title}” anyway, but you would be working on it at the same time.</p>
        <div className="modal-actions">
          <Button ref={cancel} onClick={() => answer(false)}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => answer(true)}>
            Open anyway
          </Button>
        </div>
      </div>
    </Modal>
  );
}
