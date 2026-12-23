// PROTOTYPE (#150), throwaway. An upload that sends nothing.
import { useFireshare } from "../../state/fireshare";
import { useHighlights } from "../../state/highlights";
import { toast } from "../../state/toasts";

export function openFakeUpload(title = "The door", showRange = true) {
  const recording = useHighlights.getState().id;
  useFireshare.getState().openUpload({
    gameName: "Goblin Tunnels", defaultTitle: title, submitLabel: showRange ? "Export & upload" : "Upload", showRange,
    clip: recording && showRange ? { recording, segments: [{ startS: 905, endS: 925 }] } : null,
    onSubmit: (m) => void toast.info(`Prototype: "${m.title ?? title}" would be uploaded now`),
  });
}
