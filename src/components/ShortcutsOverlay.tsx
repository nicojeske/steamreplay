import { useRef, useState, type RefObject } from "react";
import { ChevronRight } from "lucide-react";
import { shortcutScreen, shortcutSections, type ShortcutScreen } from "../lib/shortcuts";
import { useClipEditor } from "../state/clipEditor";
import { useConnectedServer } from "../state/fireshare";
import { useUi } from "../state/ui";
import { Kbd } from "./ui/misc";
import { Sheet } from "./ui/Sheet";

type Props = { open: boolean; onClose: () => void; recordingOpen: boolean };
type Section = ReturnType<typeof shortcutSections>[number];

/** Every keyboard shortcut, opened with `?` as a sheet beside the app, so they can be tried: the current screen's first, with a search. */
export function ShortcutsOverlay({ open, onClose, recordingOpen }: Props) {
  const inClipEditor = useClipEditor((s) => s.entry !== null);
  const topTab = useUi((s) => s.topTab);
  const screen = shortcutScreen({ inClipEditor, recordingOpen, topTab });
  const search = useRef<HTMLInputElement>(null);
  return (
    <Sheet open={open} onClose={onClose} title="Keyboard shortcuts" initialFocus={search}>
      <ShortcutList screen={screen} search={search} />
    </Sheet>
  );
}

/** Mounted with the sheet, so each opening starts without a search and folded as the screen says. */
function ShortcutList({ screen, search }: { screen: ShortcutScreen; search: RefObject<HTMLInputElement | null> }) {
  const [query, setQuery] = useState("");
  const sections = shortcutSections(screen, query, useConnectedServer() !== null);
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
          <details key={`${screen}-${s.group}`} className="shortcuts-folded folded">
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
