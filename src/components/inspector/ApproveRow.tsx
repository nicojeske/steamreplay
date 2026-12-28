import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import type { HighlightRecord } from "../../bindings";
import { clipRange, type ClipRange } from "../../lib/approvePeople";
import {
  cancelApprove,
  confirmApprove,
  keepTitle,
  keptTitle,
  needsGame,
  savedSegments,
  useHighlights,
} from "../../state/highlights";
import { sentence } from "../../lib/failure";
import { guessGame, isConfigured, useFireshare } from "../../state/fireshare";
import { Button } from "../ui/Button";
import { PeopleChips } from "../fireshare/PeopleChips";
import {
  usePeopleSelection,
  usePickerOptions,
  type PickerOptions,
} from "../fireshare/usePeoplePicker";

/** What can have the keyboard in the picker. */
type Place = "title" | "people" | "game" | "cancel" | "approve";

/**
 * The approve picker of a row, all in one: the title (pre-filled with Claude's and focused), with
 * Fireshare connected the people (starting with those guessed in the range being approved, else
 * those of the last approval) and, when none is remembered for the recording's Steam game
 * (`gameName`), the Fireshare game (pre-guessed by name), then Cancel and Approve.
 *
 * Enter goes from the title to the people, to the game if it is asked, then approves; Esc cancels;
 * Tab moves through the fields and buttons. Outside the title and the game, `1`-`9` toggle the first
 * nine people (the rest are clicked). No plain key pressed in the picker reaches the app's shortcuts.
 */
export function ApproveRow({
  r,
  gameName,
}: {
  r: HighlightRecord;
  gameName: string;
}) {
  const connected = useFireshare((s) => isConfigured(s.config));
  // The open recording and what approving would save, as they are when the picker opens (the dev
  // can't change the selection while it is open).
  const [clip] = useState((): ClipRange | null => {
    const recording = useHighlights.getState().id;
    return recording ? clipRange(recording, savedSegments(r) ?? []) : null;
  });
  const options = usePickerOptions(connected, gameName, clip);
  const { selected, toggle, toggleKey } = usePeopleSelection(options);
  // Kept with the suggestion's edits, so that it is here when the picker opens again.
  const [title, setTitle] = useState(() => keptTitle(r) ?? r.title);
  const [at, setAt] = useState<Place>("title");
  /** `undefined`: not picked yet, so the guess by name stands. */
  const [game, setGame] = useState<number | null | undefined>(undefined);
  const titleRef = useRef<HTMLInputElement>(null);
  const peopleRef = useRef<HTMLDivElement>(null);
  const gameRef = useRef<HTMLSelectElement>(null);

  const ready = connected && options.status === "ready" ? options : null;
  const askGame = ready !== null && needsGame(ready.remembered, ready.games);
  const guessed = useMemo(
    () => (ready ? guessGame(ready.games, gameName, null) : null),
    [ready, gameName],
  );
  const chosenGame = game === undefined ? guessed : game;

  // All of the row stays in sight, also when the people arrive and make it taller.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    rootRef.current?.closest("li")?.scrollIntoView({ block: "nearest" });
    rootRef.current?.scrollIntoView({ block: "nearest" });
  }, [options.status]);

  const confirm = () =>
    confirmApprove(
      r,
      title,
      // People `null`: none were offered, so none are saved and the remembered ones stay.
      connected
        ? {
            gameName,
            people: ready ? selected : null,
            ...(askGame ? { game: chosenGame } : {}),
          }
        : null,
    );

  /** The field Enter goes on to; `null`: it approves. */
  const nextField = at === "title" && connected ? peopleRef : at === "people" && askGame ? gameRef : null;

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing) return;
    e.stopPropagation();
    const onButton = at === "cancel" || at === "approve";
    if (e.key === "Tab") {
      // From a clicked person, back to the title and not to the group around the people.
      if (e.shiftKey && at === "people") {
        e.preventDefault();
        titleRef.current?.focus();
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (!e.repeat) cancelApprove();
    } else if (e.key === "Enter") {
      if (onButton && !e.repeat) return;
      e.preventDefault();
      // A held Enter must not run through to the approval.
      if (e.repeat) return;
      if (nextField) nextField.current?.focus();
      else confirm();
    } else if (at === "people" || (onButton && e.key !== " ")) {
      e.preventDefault();
      if (!e.repeat) toggleKey(e.key);
    }
  };

  const enter =
    at === "cancel" ? "Enter: cancel" : nextField === peopleRef ? "Enter: people" : nextField === gameRef ? "Enter: game" : "Enter: approve";
  const numbers = at !== "title" && at !== "game" && ready !== null && ready.tags.length > 0;

  return (
    <div
      className="highlight-approve"
      role="group"
      aria-label="Approve"
      ref={rootRef}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={onKeyDown}
    >
      <input
        ref={titleRef}
        className="input"
        aria-label="Highlight title"
        autoFocus
        value={title}
        onFocus={() => setAt("title")}
        onChange={(e) => {
          setTitle(e.target.value);
          keepTitle(r, e.target.value);
        }}
      />
      {connected && (
        <div
          className="highlight-approve-people"
          role="group"
          aria-label="People"
          ref={peopleRef}
          tabIndex={0}
          onFocus={() => setAt("people")}
        >
          <People options={options} selected={selected} onToggle={toggle} />
        </div>
      )}
      {askGame && (
        <select
          ref={gameRef}
          className="select"
          aria-label="Fireshare game"
          title={`Fireshare game for ${gameName} (asked once)`}
          value={chosenGame ?? ""}
          onFocus={() => setAt("game")}
          onChange={(e) => setGame(e.target.value ? Number(e.target.value) : null)}
        >
          <option value="">No game</option>
          {ready?.games.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
      )}
      <div className="highlight-actions">
        <span className="highlight-approve-hint faint">
          <span>{enter}</span>
          {numbers && <span>· 1–9: people</span>}
        </span>
        <Button size="sm" variant="ghost" onFocus={() => setAt("cancel")} onClick={cancelApprove} title="Cancel (Esc)">
          Cancel
        </Button>
        <Button size="sm" variant="primary" onFocus={() => setAt("approve")} onClick={confirm} title="Keep it with the selection as its range">
          Approve
        </Button>
      </div>
    </div>
  );
}

function People({
  options,
  selected,
  onToggle,
}: {
  options: PickerOptions;
  selected: string[];
  onToggle: (name: string) => void;
}) {
  if (options.status === "loading")
    return <p className="muted">Loading people…</p>;
  if (options.status === "error") {
    return (
      <p className="muted break-words">
        Could not load the people: {sentence(options.message)} Approving works
        without them; upload it again from the row later.
      </p>
    );
  }
  if (options.tags.length === 0)
    return (
      <p className="muted">
        The server has no tags. Approving works without people.
      </p>
    );
  return (
    <PeopleChips
      tags={options.tags}
      selected={selected}
      onToggle={onToggle}
      tabbable={false}
    />
  );
}
