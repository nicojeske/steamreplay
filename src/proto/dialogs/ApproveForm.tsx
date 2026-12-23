// PROTOTYPE (#150), throwaway. The approve picker as one form instead of steps: in its row, or in a popover beside it.
// Keys are today's: Enter goes title → people → (game) → approve; 1–9 toggle people; Esc cancels.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Popover } from "radix-ui";
import type { HighlightRecord } from "../../bindings";
import type { ClipRange } from "../../lib/approvePeople";
import { cancelApprove, confirmApprove, needsGame, savedSegments, useHighlights } from "../../state/highlights";
import { guessGame, isConfigured, useFireshare } from "../../state/fireshare";
import { PeopleChips } from "../../components/fireshare/PeopleChips";
import { usePeopleSelection, usePickerOptions } from "../../components/fireshare/usePeoplePicker";
import { ApproveRow } from "../../components/inspector/ApproveRow";
import { Button } from "../../components/ui/Button";
import { Kbd } from "../../components/ui/misc";
import { usePlaces } from "./state";

type Props = { r: HighlightRecord; gameName: string };

export function Approve({ r, gameName }: Props) {
  const place = usePlaces((s) => s.approve);
  if (place === "steps") return <ApproveRow r={r} gameName={gameName} />;
  if (place === "form") return <div className="ap-row" onClick={(e) => e.stopPropagation()}><Form r={r} gameName={gameName} /></div>;
  return <Beside><Form r={r} gameName={gameName} rows /></Beside>;
}

function Beside({ children }: { children: ReactNode }) {
  return (
    <Popover.Root open onOpenChange={(o) => !o && cancelApprove()}>
      <Popover.Anchor asChild><span className="ap-anchor" /></Popover.Anchor>
      <Popover.Portal>
        <Popover.Content className="popover ap-pop" side="left" align="start" alignOffset={-34} sideOffset={12} collisionPadding={{ top: 42, bottom: 31, left: 8, right: 8 }} onOpenAutoFocus={(e) => e.preventDefault()} onInteractOutside={(e) => e.preventDefault()} onClick={(e) => e.stopPropagation()}>
          <header className="pl-head"><span className="pl-title">Approve</span></header>
          {children}
          <Popover.Arrow className="ap-arrow" width={14} height={7} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Form({ r, gameName, rows }: Props & { rows?: boolean }) {
  const connected = useFireshare((s) => isConfigured(s.config));
  const [clip] = useState((): ClipRange | null => {
    const recording = useHighlights.getState().id;
    return recording ? { recording, segments: savedSegments(r) ?? [] } : null;
  });
  const options = usePickerOptions(connected, gameName, clip);
  const { selected, toggle, toggleKey } = usePeopleSelection(options);
  const [title, setTitle] = useState(r.title);
  const [game, setGame] = useState<number | null | undefined>(undefined);
  const root = useRef<HTMLDivElement>(null);
  const people = useRef<HTMLDivElement>(null);
  const gameRef = useRef<HTMLSelectElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const ready = connected && options.status === "ready" ? options : null;
  const askGame = ready !== null && needsGame(ready.remembered, ready.games);
  const guessed = useMemo(() => (ready ? guessGame(ready.games, gameName, null) : null), [ready, gameName]);
  const chosen = game === undefined ? guessed : game;
  useEffect(() => titleRef.current?.focus(), []);
  useEffect(() => {
    if (!rows) root.current?.closest("li")?.scrollIntoView({ block: "nearest" });
  }, [rows, options.status]);
  const confirm = () => confirmApprove(r, title, connected ? { gameName, people: ready ? selected : null, ...(askGame ? { game: chosen } : {}) } : null);

  const next = () => {
    const at = document.activeElement;
    if (at === titleRef.current && connected) people.current?.focus();
    else if (askGame && at !== gameRef.current) gameRef.current?.focus();
    else confirm();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    e.stopPropagation();
    if (e.key === "Escape") { e.preventDefault(); cancelApprove(); return; }
    if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement && e.target.closest(".ap-actions"))) { e.preventDefault(); if (!e.repeat) next(); return; }
    if (e.target === titleRef.current || e.target === gameRef.current || e.key === "Tab") return;
    e.nativeEvent.stopImmediatePropagation();
    if (/^[1-9]$/.test(e.key) && !e.repeat) { e.preventDefault(); toggleKey(e.key); }
  };
  return (
    <div className={`ap-form ${rows ? "is-rows" : ""}`} ref={root} onKeyDown={onKey}>
      <label className="ap-line"><span>Title</span><input ref={titleRef} className="input" aria-label="Highlight title" value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      {connected && (
        <div className="ap-line">
          <span>People</span>
          <div ref={people} tabIndex={-1} className="ap-people">
            {options.status === "loading" && <span className="muted">Loading people…</span>}
            {options.status === "error" && <span className="muted break">Could not load people ({options.message}). Approving works without them.</span>}
            {ready && <PeopleChips tags={ready.tags} selected={selected} onToggle={toggle} tabbable={false} />}
          </div>
        </div>
      )}
      {askGame && (
        <label className="ap-line" title={`Asked once for ${gameName}`}>
          <span>Game</span>
          <select ref={gameRef} className="select" aria-label="Fireshare game" value={chosen ?? ""} onChange={(e) => setGame(e.target.value ? Number(e.target.value) : null)}>
            <option value="">No game</option>
            {ready?.games.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        </label>
      )}
      <div className="ap-actions">
        <span className="faint">{connected && "1–9 toggle people"}</span>
        <span className="spacer" />
        <Button size="sm" variant="ghost" onClick={cancelApprove}>Cancel</Button>
        <Button size="sm" variant="primary" onClick={confirm}>Approve <Kbd>Enter</Kbd></Button>
      </div>
    </div>
  );
}
