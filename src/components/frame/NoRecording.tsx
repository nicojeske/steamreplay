// The wide panel in the place of a recording while none is open.

import type { ReactNode } from "react";
import { Check, FolderSearch, FolderX, MousePointerClick, X } from "lucide-react";
import { checkedFolders } from "../../lib/nightcap";
import { SHORTCUTS } from "../../lib/shortcuts";
import { openRecording, useRecordings } from "../../state/recordings";
import { Button } from "../ui/Button";
import { EmptyState, Kbd } from "../ui/misc";
import { LoadFailed } from "../ui/states";
import { Panel } from "./Panel";

/** The keys that help at first. */
const HINTS = ["playPause", "nextSpike", "setIn", "export", "shortcuts"] as const;

/** Why no recording shows: none is picked, there are none, they could not be read, or the picked one failed to open. */
export function NoRecording({ onChooseFolder }: { onChooseFolder: () => void }) {
  const sessions = useRecordings((s) => s.sessions);
  const listError = useRecordings((s) => s.listError);
  const selectedId = useRecordings((s) => s.selectedId);
  const recording = useRecordings((s) => s.recording);
  let content: ReactNode = null;
  if (listError !== null) {
    content = (
      <CheckedFolders icon={<FolderX size={30} />} title="Recordings could not be read" onChoose={onChooseFolder}>
        The Library says why, and can try again.
      </CheckedFolders>
    );
  } else if (sessions === null) {
    // The last recording may reopen in a moment: nothing to say yet.
  } else if (sessions.length === 0) {
    content = (
      <CheckedFolders icon={<FolderSearch size={30} />} title="No recordings found" onChoose={onChooseFolder}>
        SteamReplay lists Steam's background recordings and saved clips, and Nightcap's recordings. Turn on background recording in Steam (Settings →
        Game Recording) or start Nightcap, play a bit, then refresh.
      </CheckedFolders>
    );
  } else if (selectedId !== null && recording?.kind === "failed") {
    content = <LoadFailed title="This recording could not be opened" message={recording.message} details={recording.details} onRetry={() => void openRecording(selectedId)} />;
  } else {
    content = <PickARecording />;
  }
  return (
    <main className="column column-middle">
      <Panel label="Recording">{content}</Panel>
    </main>
  );
}

/** What to do, and the keys that help. */
function PickARecording() {
  return (
    <EmptyState icon={<MousePointerClick size={30} />} title="Pick a recording" className="stage-empty">
      <p className="muted">Choose a recording or clip in the Library to watch it, find the moments and cut a clip.</p>
      <dl className="hint-keys">
        {HINTS.map((id) => {
          const s = SHORTCUTS.find((x) => x.id === id);
          return (
            s && (
              <div key={id}>
                <dt>
                  <Kbd>{s.keys}</Kbd>
                </dt>
                <dd>{s.action}</dd>
              </div>
            )
          );
        })}
      </dl>
    </EmptyState>
  );
}

/** Where the app looked, as far as known, and how to point it elsewhere. */
function CheckedFolders({ icon, title, onChoose, children }: { icon: ReactNode; title: string; onChoose: () => void; children: ReactNode }) {
  const info = useRecordings((s) => s.info);
  const infoError = useRecordings((s) => s.infoError);
  return (
    <EmptyState icon={icon} title={title} className="onboarding">
      <p className="muted">{children}</p>
      {info ? (
        <>
          <h4 className="subheading">Checked these folders</h4>
          <ul className="checks">
            {checkedFolders(info).map((c) => (
              <li key={c.path} className={c.exists ? "" : "faint"}>
                {c.exists ? <Check size={14} className="ok" /> : <X size={14} />}
                <span className="break">{c.path}</span>
              </li>
            ))}
            {info.recordingsRootOverride && (
              <li>
                <span>Override:</span> <span className="break">{info.recordingsRootOverride}</span>
              </li>
            )}
          </ul>
        </>
      ) : (
        infoError !== null && <p className="muted break-words">The checked folders are not known: {infoError}</p>
      )}
      <Button variant="primary" onClick={onChoose}>
        Choose recordings folder…
      </Button>
    </EmptyState>
  );
}
