import { useRef, useState } from "react";
import { useExports } from "../../state/exports";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";

/** The question before a clipped selection is exported (see `exportClip`). Mounted once, with the app. */
export function ClippedQuestion() {
  const question = useExports((s) => s.clippedQuestion);
  const answer = useExports((s) => s.answerClipped);
  const goOn = useRef<HTMLButtonElement>(null);
  // Kept while the dialog closes, so it doesn't empty as it goes.
  const [names, setNames] = useState<readonly string[]>([]);
  if (question && question.names !== names) setNames(question.names);

  // The second click of a double-click on an export button lands outside: it must not cancel.
  return (
    <Modal
      open={question !== null}
      onClose={() => answer(false)}
      title="Already clipped"
      className="confirm-modal"
      initialFocus={goOn}
      keepOnOutsideClick
    >
      {/* An Enter still held from the name field or a button repeats into the focused button: only a new press answers. */}
      <div onKeyDown={(e) => e.key === "Enter" && e.repeat && e.preventDefault()}>
        <p>At least half of this selection is in:</p>
        <ul>
          {names.map((name, i) => (
            <li key={i} className="break">
              {name}
            </li>
          ))}
        </ul>
        <div className="modal-actions">
          <Button onClick={() => answer(false)}>Cancel</Button>
          <Button ref={goOn} variant="primary" onClick={() => answer(true)}>
            Export anyway
          </Button>
        </div>
      </div>
    </Modal>
  );
}
