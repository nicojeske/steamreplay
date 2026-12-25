import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { sentence } from "../../lib/failure";
import { answerLeave, leaveToQuit, useClipEditor } from "../../state/clipEditor";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";

/**
 * The question before a clip with an unsaved edit is left (see `leaveClip`). Closing the window asks
 * it too. Mounted once, with the app.
 */
export function LeaveQuestion() {
  const asking = useClipEditor((s) => s.asking);
  const error = useClipEditor((s) => s.edits?.error ?? null);

  useEffect(() => {
    const unlisten = getCurrentWindow().onCloseRequested(async (e) => {
      if (!(await leaveToQuit())) e.preventDefault();
    });
    return () => void unlisten.then((stop) => stop());
  }, []);

  const keep = () => answerLeave(false);
  return (
    <Modal open={asking} onClose={keep} title="Your last edit is not saved" className="confirm-modal">
      <p className="break">{error === null ? "Fireshare has not stored it yet." : `Fireshare has not stored it: ${sentence(error)}`}</p>
      <p>Keep editing to save it later, or discard it and leave the clip.</p>
      <div className="modal-actions">
        <Button onClick={keep}>Keep editing</Button>
        <Button variant="danger" onClick={() => answerLeave(true)}>
          Discard
        </Button>
      </div>
    </Modal>
  );
}
