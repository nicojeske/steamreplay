import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import type { HighlightRecord } from "../../bindings";
import type { ClipRange } from "../../lib/approvePeople";
import {
  cancelApprove,
  confirmApprove,
  needsGame,
  savedSegments,
  useHighlights,
} from "../../state/highlights";
import { guessGame, isConfigured, useFireshare } from "../../state/fireshare";
import { PeopleChips } from "../fireshare/PeopleChips";
import {
  usePeopleSelection,
  usePickerOptions,
  type PickerOptions,
} from "../fireshare/usePeoplePicker";

/**
 * The approve picker of a row: the title (pre-filled with Claude's and focused), then, with
 * Fireshare connected, the people (starting with those guessed in the range being approved, else
 * those of the last approval), and the Fireshare game when none is remembered for the
 * recording's Steam game (`gameName`). Without Fireshare it is only the title row and Enter approves.
 *
 * Title: Tab or Enter moves on, Esc cancels. People: `1`-`9` toggle the first nine tags, the rest
 * are clicked, Enter confirms (or moves to the game), Esc cancels, Shift+Tab goes back to the
 * title. Game: a select pre-guessed by name, Enter confirms, Esc cancels, Shift+Tab goes back to
 * the people. In the people step every key is taken (so no sweep or timeline shortcut fires)
 * except those with Ctrl, Alt or Meta.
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
    return recording ? { recording, segments: savedSegments(r) ?? [] } : null;
  });
  const options = usePickerOptions(connected, gameName, clip);
  const { selected, toggle, toggleKey } = usePeopleSelection(options);
  const [title, setTitle] = useState(r.title);
  const [step, setStep] = useState<"title" | "people" | "game">("title");
  /** `undefined`: not picked yet, so the guess by name stands. */
  const [game, setGame] = useState<number | null | undefined>(undefined);
  const peopleRef = useRef<HTMLDivElement>(null);
  const gameRef = useRef<HTMLSelectElement>(null);

  const ready = connected && options.status === "ready" ? options : null;
  const askGame = ready !== null && needsGame(ready.remembered, ready.games);
  const guessed = useMemo(
    () => (ready ? guessGame(ready.games, gameName, null) : null),
    [ready, gameName],
  );
  const chosenGame = game === undefined ? guessed : game;

  useEffect(() => {
    if (step === "people") peopleRef.current?.focus();
    if (step === "game") gameRef.current?.focus();
  }, [step]);

  // The picker with its key hints stays in sight, also when the people arrive and make it taller.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    rootRef.current?.closest("li")?.scrollIntoView({ block: "nearest" });
    rootRef.current?.scrollIntoView({ block: "nearest" });
  }, [step, options.status]);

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

  const onPeopleKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    if (e.key === "Tab") {
      if (e.shiftKey) setStep("title");
    } else if (e.repeat) {
      // A held Enter that moved here from the title must not confirm.
    } else if (e.key === "Escape") cancelApprove();
    else if (e.key === "Enter") {
      if (askGame) setStep("game");
      else confirm();
    } else toggleKey(e.key);
  };

  // The select keeps its own keys (arrows, letters) to choose a game.
  const onGameKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Tab" && e.shiftKey) {
      e.preventDefault();
      setStep("people");
    } else if (e.key === "Escape" || e.key === "Enter") {
      e.preventDefault();
      if (e.repeat) return;
      if (e.key === "Escape") cancelApprove();
      else confirm();
    }
  };

  return (
    <div className="highlight-approve" ref={rootRef} onClick={(e) => e.stopPropagation()}>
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
            {connected
              ? "Enter or Tab: people · Esc cancels"
              : "Enter keeps it with the selection · Esc cancels"}
          </span>
        </form>
      ) : step === "people" ? (
        <div
          className="highlight-approve-people"
          ref={peopleRef}
          tabIndex={-1}
          onKeyDown={onPeopleKey}
        >
          <div className="highlight-title">{title.trim() || r.title}</div>
          <People options={options} selected={selected} onToggle={toggle} />
          <span className="faint">
            {askGame
              ? "1–9 toggle · Enter: game · Esc cancels · Shift+Tab: title"
              : "1–9 toggle · Enter keeps it with the selection · Esc cancels · Shift+Tab: title"}
          </span>
        </div>
      ) : (
        <div className="highlight-approve-people" onKeyDown={onGameKey}>
          <div className="highlight-title">{title.trim() || r.title}</div>
          <label className="highlight-approve-game">
            <span className="muted">
              Fireshare game for {gameName} (asked once)
            </span>
            <select
              ref={gameRef}
              className="select"
              aria-label="Fireshare game"
              value={chosenGame ?? ""}
              onChange={(e) =>
                setGame(e.target.value ? Number(e.target.value) : null)
              }
            >
              <option value="">No game</option>
              {ready?.games.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </label>
          <span className="faint">
            Enter keeps it with the selection · Esc cancels · Shift+Tab: people
          </span>
        </div>
      )}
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
      <p className="muted break">
        Could not load people from Fireshare ({options.message}). Approving
        works without them; upload it again from the row later.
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
