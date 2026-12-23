import { useRef, useState, type RefObject } from "react";
import { ChevronRight } from "lucide-react";
import { shortcutSections, type ShortcutScreen } from "../lib/shortcuts";
import { useClipEditor } from "../state/clipEditor";
import { useUi } from "../state/ui";
import { Modal } from "./ui/Modal";
import { Kbd } from "./ui/misc";
import { usePlaces } from "../proto/dialogs/state";

type Props = { open: boolean; onClose: () => void; recordingOpen: boolean };
type Section = ReturnType<typeof shortcutSections>[number];

/** Every keyboard shortcut, opened with `?`: the current screen's first, with a search. */
export function ShortcutsOverlay({ open, onClose, recordingOpen }: Props) {
  const inClipEditor = useClipEditor((s) => s.entry !== null);
  const onHighlights = useUi((s) => s.inspectorTab === "highlights");
  const screen = inClipEditor ? "clipEditor" : !recordingOpen ? "none" : onHighlights ? "highlights" : "recording";
  const sheet = usePlaces((s) => s.shortcuts === "sheet");
  const search = useRef<HTMLInputElement>(null);
  return (
    <Modal open={open} onClose={onClose} title="Keyboard shortcuts" sheet={sheet} className={`shortcuts-modal ${sheet ? "as-sheet" : ""}`} initialFocus={search}>
      <ShortcutList screen={screen} search={search} />
    </Modal>
  );
}

/** Mounted with the dialog, so each opening starts without a search and folded as the screen says. */
function ShortcutList({ screen, search }: { screen: ShortcutScreen; search: RefObject<HTMLInputElement | null> }) {
  const [query, setQuery] = useState("");
  const sections = shortcutSections(screen, query);
  const shown = sections.filter((s) => s.open);
  const folded = sections.filter((s) => !s.open);
  return (
    <>
      <div className="shortcuts-search">
        <input
          ref={search}
          type="search"
          className="input"
          placeholder="Search by key or action"
          aria-label="Search shortcuts"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <div className="shortcuts-list">
        {sections.length === 0 && <p className="muted">No shortcut matches “{query.trim()}”.</p>}
        <div className="shortcuts-grid">
          {shown.map((s) => (
            <section key={s.group}>
              <h3>{s.group}</h3>
              <Rows section={s} />
            </section>
          ))}
        </div>
        {folded.map((s) => (
          // Keyed by screen as well, so a group never stays unfolded from another one.
          <details key={`${screen}-${s.group}`} className="shortcuts-folded">
            <summary>
              <ChevronRight size={14} aria-hidden />
              <h3>{s.group}</h3>
            </summary>
            <Rows section={s} />
          </details>
        ))}
      </div>
    </>
  );
}

function Rows({ section }: { section: Section }) {
  return (
    <dl>
      {section.shortcuts.map((s) => (
        <div key={s.id} className="shortcut-row">
          <dt>{s.action}</dt>
          <dd>
            <Kbd>{s.keys}</Kbd>
          </dd>
        </div>
      ))}
    </dl>
  );
}
