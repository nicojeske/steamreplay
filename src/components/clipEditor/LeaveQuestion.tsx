import { useEffect, useMemo } from "react";
import { usePlaces } from "../../proto/dialogs/state";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { answerLeave, leaveClip, useClipEditor } from "../../state/clipEditor";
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
      if (!(await leaveClip())) e.preventDefault();
    });
    return () => void unlisten.then((stop) => stop());
  }, []);

  // PROTOTYPE (#150): asked under the clip bar, at the save state. The yellow bar also asks without an edit.
  const under = usePlaces((s) => s.leave === "popover");
  const style = useMemo(() => {
    const bar = asking && under ? document.querySelector(".cd-bar")?.getBoundingClientRect() : null;
    return bar ? { left: bar.left, top: bar.bottom + 4, transform: "none" } : undefined;
  }, [asking, under]);
  const answer = (discard: boolean) => { useClipEditor.setState({ asking: false }); answerLeave(discard); };
  const keep = () => answer(false);
  return (
    <Modal open={asking} onClose={keep} title="Your last edit is not saved" className={`confirm-modal ${style ? "as-popover" : ""}`} style={style} clear={!!style}>
      <p className="break">{error === null ? "Fireshare has not stored it yet." : `Fireshare has not stored it: ${error}`}</p>
      <p>Keep editing to save it later, or discard it and leave the clip.</p>
      <div className="modal-actions">
        <Button onClick={keep}>Keep editing</Button>
        <Button variant="danger" onClick={() => answer(true)}>
          Discard
        </Button>
      </div>
    </Modal>
  );
}
