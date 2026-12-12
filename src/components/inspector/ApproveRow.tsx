import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { HighlightRecord, Tag } from "../../bindings";
import { commands } from "../../bindings";
import { errorMessage, unwrap } from "../../lib/ipc";
import { cancelApprove, confirmApprove } from "../../state/highlights";
import { isConfigured, useFireshare } from "../../state/fireshare";

/** The server's tags and the people of the last approval, loaded in the background. */
type PeopleOptions = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; tags: Tag[]; last: string[] };

function usePeopleOptions(connected: boolean): PeopleOptions {
  const loadOptions = useFireshare((s) => s.loadOptions);
  const [options, setOptions] = useState<PeopleOptions>({ status: "loading" });
  useEffect(() => {
    if (!connected) return;
    let current = true;
    Promise.all([loadOptions(), unwrap(commands.getFireshareLastPeople()).catch((): string[] => [])]).then(
      ([o, last]) => current && setOptions({ status: "ready", tags: o.tags, last }),
      (e: unknown) => current && setOptions({ status: "error", message: errorMessage(e) }),
    );
    return () => {
      current = false;
    };
  }, [connected, loadOptions]);
  return options;
}

/**
 * The approve picker of a row: the title (pre-filled with Claude's and focused), then, with
 * Fireshare connected, the people. Without Fireshare it is only the title row and Enter approves.
 *
 * Title: Tab or Enter moves on, Esc cancels. People: `1`-`9` toggle the first nine tags, the rest
 * are clicked, Enter confirms, Esc cancels, Shift+Tab goes back to the title. In the people step
 * every key is taken (so no sweep or timeline shortcut fires) except those with Ctrl, Alt or Meta.
 */
export function ApproveRow({ r }: { r: HighlightRecord }) {
  const connected = useFireshare((s) => isConfigured(s.config));
  const options = usePeopleOptions(connected);
  const [title, setTitle] = useState(r.title);
  const [step, setStep] = useState<"title" | "people">("title");
  /** `null`: nothing toggled yet, so the remembered people stand. */
  const [picked, setPicked] = useState<string[] | null>(null);
  const peopleRef = useRef<HTMLDivElement>(null);

  const tags = options.status === "ready" ? options.tags : [];
  const remembered = useMemo(
    () => (options.status === "ready" ? options.tags.filter((t) => options.last.includes(t.name)).map((t) => t.name) : []),
    [options],
  );
  const selected = picked ?? remembered;

  useEffect(() => {
    if (step === "people") peopleRef.current?.focus();
  }, [step]);

  const toggle = (name: string) =>
    setPicked((current) => {
      const now = current ?? remembered;
      return now.includes(name) ? now.filter((n) => n !== name) : [...now, name];
    });
  // `null`: no people were offered, so none are saved and the remembered ones stay.
  const confirm = () => confirmApprove(r, title, connected && options.status === "ready" ? selected : null);

  const onPeopleKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    if (e.key === "Tab") {
      if (e.shiftKey) setStep("title");
    } else if (e.repeat) {
      // A held Enter that moved here from the title must not confirm.
    } else if (e.key === "Escape") cancelApprove();
    else if (e.key === "Enter") confirm();
    else if (/^[1-9]$/.test(e.key)) {
      const tag = tags[Number(e.key) - 1];
      if (tag) toggle(tag.name);
    }
  };

  return (
    <div className="highlight-approve" onClick={(e) => e.stopPropagation()}>
      {step === "title" ? (
        <form
          className="highlight-approve-title"
          onSubmit={(e) => {
            e.preventDefault();
            if (connected) setStep("people");
            else confirm();
          }}
        >
          <input
            className="input"
            aria-label="Highlight title"
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                cancelApprove();
              } else if (e.key === "Tab" && !e.shiftKey && connected) {
                e.preventDefault();
                setStep("people");
              }
            }}
          />
          <span className="faint">
            {connected ? "Enter or Tab: people · Esc cancels" : "Enter keeps it with the selection · Esc cancels"}
          </span>
        </form>
      ) : (
        <div className="highlight-approve-people" ref={peopleRef} tabIndex={-1} onKeyDown={onPeopleKey}>
          <div className="highlight-title">{title.trim() || r.title}</div>
          <People options={options} selected={selected} onToggle={toggle} />
          <span className="faint">1–9 toggle · Enter keeps it with the selection · Esc cancels · Shift+Tab: title</span>
        </div>
      )}
    </div>
  );
}

function People({ options, selected, onToggle }: { options: PeopleOptions; selected: string[]; onToggle: (name: string) => void }) {
  if (options.status === "loading") return <p className="muted">Loading people…</p>;
  if (options.status === "error") {
    return <p className="muted break">Could not load the people ({options.message}). Approving works without them.</p>;
  }
  if (options.tags.length === 0) return <p className="muted">The server has no tags. Approving works without people.</p>;
  return (
    <div className="tag-chips">
      {options.tags.map((t, i) => {
        const on = selected.includes(t.name);
        return (
          <button
            key={t.id}
            type="button"
            tabIndex={-1}
            className={`tag-chip${on ? " is-on" : ""}`}
            style={{ "--tag": t.color ?? "var(--accent)" } as CSSProperties}
            aria-pressed={on}
            onClick={() => onToggle(t.name)}
          >
            {i < 9 && <span className="tag-num num">{i + 1}</span>}
            {t.name}
          </button>
        );
      })}
    </div>
  );
}
