import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import type { Game, GuessedPerson, HighlightRecord, Segment, Tag } from "../../bindings";
import { commands } from "../../bindings";
import { errorMessage, unwrap } from "../../lib/ipc";
import { initialPeople } from "../../lib/approvePeople";
import {
  cancelApprove,
  confirmApprove,
  needsGame,
  savedSegments,
  useHighlights,
} from "../../state/highlights";
import { guessGame, isConfigured, useFireshare } from "../../state/fireshare";

/**
 * The server's tags and games, the people of the last approval, the people guessed in the range
 * being approved and the Fireshare game remembered for the Steam game, loaded in the background.
 */
type PickerOptions =
  | { status: "loading" }
  | { status: "error"; message: string }
  | {
      status: "ready";
      tags: Tag[];
      games: Game[];
      last: string[];
      guessed: GuessedPerson[];
      remembered: number | null;
    };

/**
 * `recording` is the open recording and `ranges` what approving would save, as they are when the
 * picker opens (the dev can't change the selection while it is open).
 */
function usePickerOptions(
  connected: boolean,
  gameName: string,
  recording: string | null,
  ranges: Segment[],
): PickerOptions {
  const loadOptions = useFireshare((s) => s.loadOptions);
  const [options, setOptions] = useState<PickerOptions>({ status: "loading" });
  useEffect(() => {
    if (!connected) return;
    let current = true;
    Promise.all([
      loadOptions(),
      unwrap(commands.getFireshareLastPeople()).catch((): string[] => []),
      // The cache only, never Fireshare; without it the last people stand.
      recording
        ? unwrap(commands.getGuessedPeople(recording, ranges)).catch(
            (): GuessedPerson[] => [],
          )
        : [],
      unwrap(commands.getFireshareGame(gameName)).catch(() => null),
    ]).then(
      ([o, last, guessed, remembered]) =>
        current &&
        setOptions({
          status: "ready",
          tags: o.tags,
          games: o.games,
          last,
          guessed,
          remembered,
        }),
      (e: unknown) =>
        current && setOptions({ status: "error", message: errorMessage(e) }),
    );
    return () => {
      current = false;
    };
  }, [connected, loadOptions, gameName, recording, ranges]);
  return options;
}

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
  const [recording] = useState(() => useHighlights.getState().id);
  const [ranges] = useState(() => savedSegments(r) ?? []);
  const options = usePickerOptions(connected, gameName, recording, ranges);
  const [title, setTitle] = useState(r.title);
  const [step, setStep] = useState<"title" | "people" | "game">("title");
  /** `null`: nothing toggled yet, so the starting people stand. */
  const [picked, setPicked] = useState<string[] | null>(null);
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

  const tags = options.status === "ready" ? options.tags : [];
  /** The people guessed in the range, else those of the last approval. */
  const starting = useMemo(
    () =>
      options.status === "ready"
        ? initialPeople(options.tags, options.guessed, options.last)
        : [],
    [options],
  );
  const selected = picked ?? starting;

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

  const toggle = (name: string) =>
    setPicked((current) => {
      const now = current ?? starting;
      return now.includes(name)
        ? now.filter((n) => n !== name)
        : [...now, name];
    });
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
    } else if (/^[1-9]$/.test(e.key)) {
      const tag = tags[Number(e.key) - 1];
      if (tag) toggle(tag.name);
    }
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
