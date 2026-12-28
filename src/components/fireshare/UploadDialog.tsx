import { useRef, useState, type FocusEvent, type FormEvent, type KeyboardEvent } from "react";
import { CloudUpload, RefreshCw } from "lucide-react";
import { commands, type Segment } from "../../bindings";
import { cutsLabel, joinedLength } from "../../lib/cuts";
import { sentence } from "../../lib/failure";
import { formatTimecode } from "../../lib/format";
import { unwrap } from "../../lib/ipc";
import { isTyping } from "../../lib/shortcuts";
import { outerBounds } from "../../lib/suggestions";
import { guessGame, isConfigured, useFireshare, type UploadRequest } from "../../state/fireshare";
import { Button, IconButton } from "../ui/Button";
import { Callout, Spinner } from "../ui/misc";
import { Modal } from "../ui/Modal";
import { PeopleChips } from "./PeopleChips";
import { usePeopleSelection, usePickerOptions } from "./usePeoplePicker";

/** Title, game and people of an upload to Fireshare. One dialog for the whole app. */
export function UploadDialog() {
  const request = useFireshare((s) => s.request);
  const close = useFireshare((s) => s.closeUpload);
  return (
    <Modal open={request !== null} onClose={close} title="Upload to Fireshare" className="upload-modal">
      {request && <UploadForm key={`${request.gameName}|${request.defaultTitle}`} request={request} onDone={close} />}
    </Modal>
  );
}

/** What can have the keyboard in the dialog; `form` and `dialog`: none of their fields and buttons, after a click beside them. */
type Place = "title" | "game" | "people" | "settings" | "reload" | "cancel" | "submit" | "close" | "form" | "dialog";

/** What Enter does on the buttons that don't send the form. */
const BUTTON_ENTER: Partial<Record<Place, string>> = { settings: "settings", reload: "reload", cancel: "cancel", close: "close" };

/**
 * One form, by keyboard: Enter in the title moves to the people, Enter there or in the game uploads. `1`–`9` toggle
 * the first nine people wherever the focus is, except where a digit is text: the title, and the
 * game list's type-ahead.
 */
function UploadForm({ request, onDone }: { request: UploadRequest; onDone: () => void }) {
  const config = useFireshare((s) => s.config);
  const openSettings = useFireshare((s) => s.openSettings);
  const [title, setTitle] = useState(request.defaultTitle);
  /** `undefined`: not picked yet, so the remembered game or the guess by name stands. */
  const [game, setGame] = useState<number | null | undefined>(undefined);
  const [reload, setReload] = useState(0);
  const [at, setAt] = useState<Place>("title");
  const configured = isConfigured(config);
  const options = usePickerOptions(configured, request.gameName, request.clip, reload);
  const people = usePeopleSelection(options);
  const peopleRef = useRef<HTMLDivElement>(null);
  const ready = options.status === "ready" ? options : null;
  const gameId = game !== undefined ? game : ready ? guessGame(ready.games, request.gameName, ready.remembered) : null;

  if (!configured) {
    return (
      <div className="modal-body">
        <Callout>Fireshare is not connected. Connect it in the settings first.</Callout>
        <div className="modal-footer">
          <Button variant="primary" onClick={openSettings}>
            Open settings
          </Button>
        </div>
      </div>
    );
  }

  const upload = () => {
    if (!ready) return;
    const folder = gameId === null ? null : (ready.folderRules.find((r) => r.gameId === gameId)?.folder ?? null);
    const tags = ready.tags.filter((t) => people.selected.includes(t.name));
    unwrap(commands.setFireshareGame(request.gameName, request.clip?.recording ?? null, gameId)).catch((e: unknown) => console.warn("fireshare game", e));
    unwrap(commands.setFireshareLastPeople(tags.map((t) => t.name))).catch((e: unknown) =>
      console.warn("could not remember the people", e),
    );
    request.onSubmit({ title: title.trim() || null, gameId, tagIds: tags.map((t) => t.id), folder });
    onDone();
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    upload();
  };

  const toPeople = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    if (!e.repeat) peopleRef.current?.focus();
  };

  // For the people, also on a focused chip, which Enter would otherwise toggle, and for the game.
  const uploadOnEnter = (e: KeyboardEvent) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    // A held Enter that moved here from the title must not upload.
    if (!e.repeat) upload();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || isTyping(e.target)) return;
    people.toggleKey(e.key);
  };

  /** The × is the only button outside the form. */
  const onBlur = (e: FocusEvent<HTMLFormElement>) => {
    const to = e.relatedTarget;
    if (to && !e.currentTarget.contains(to)) setAt(to instanceof HTMLButtonElement ? "close" : "dialog");
  };

  const sends = at === "game" || at === "people" || at === "submit";
  const enter = at === "title" ? options.status !== "error" && "people" : sends ? ready && request.submitLabel : BUTTON_ENTER[at];
  const inField = at === "title" || at === "game";
  const digits = !inField && at !== "close" && at !== "dialog" && ready !== null && ready.tags.length > 0;

  return (
    // Focusable, so that a click beside a field leaves the number keys working.
    <form
      className="modal-body upload-form"
      tabIndex={-1}
      onSubmit={submit}
      onKeyDown={onKeyDown}
      onFocus={(e) => e.target === e.currentTarget && setAt("form")}
      onBlur={onBlur}
    >
      {options.status === "error" && (
        <Callout tone="danger">
          Could not load games and people: {sentence(options.message)}{" "}
          <button type="button" className="link-button" onFocus={() => setAt("settings")} onClick={openSettings}>
            Settings
          </button>
        </Callout>
      )}
      {request.showRange && request.clip && <SentRange segments={request.clip.segments} />}
      <label className="upload-field">
        <span>Title</span>
        <input
          className="input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onFocus={() => setAt("title")}
          onKeyDown={toPeople}
          placeholder="The file name"
          autoFocus
        />
      </label>
      <div className="upload-field">
        <span className="upload-label">
          Game
          <IconButton
            label="Reload games and tags"
            size="sm"
            icon={<RefreshCw size={14} />}
            onFocus={() => setAt("reload")}
            onClick={() => {
              setGame(undefined);
              setReload((n) => n + 1);
            }}
          />
        </span>
        {ready ? (
          <select
            className="select"
            value={gameId ?? ""}
            onFocus={() => setAt("game")}
            onKeyDown={uploadOnEnter}
            onChange={(e) => setGame(e.target.value ? Number(e.target.value) : null)}
            aria-label="Game"
          >
            <option value="">No game</option>
            {ready.games.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        ) : (
          options.status === "loading" && <Spinner />
        )}
        {ready && gameId === null && <span className="muted hint-text">Missing a game? Add it in Fireshare, then reload.</span>}
      </div>
      {options.status !== "error" && (
        <div
          className="upload-field upload-people"
          role="group"
          aria-label="People"
          ref={peopleRef}
          tabIndex={-1}
          onFocus={() => setAt("people")}
          onKeyDown={uploadOnEnter}
        >
          <span>People</span>
          {!ready ? (
            <span className="muted">Loading people…</span>
          ) : ready.tags.length === 0 ? (
            <span className="muted">The server has no tags.</span>
          ) : (
            <PeopleChips tags={ready.tags} selected={people.selected} onToggle={people.toggle} />
          )}
        </div>
      )}
      <div className="modal-footer">
        <span className="upload-hint faint">
          {enter && <span>Enter: {enter}</span>}
          {digits && <span>1–9: people</span>}
        </span>
        <Button variant="ghost" onFocus={() => setAt("cancel")} onClick={onDone}>
          Cancel
        </Button>
        <Button variant="primary" type="submit" onFocus={() => setAt("submit")} icon={<CloudUpload size={16} />} disabled={!ready}>
          {request.submitLabel}
        </Button>
      </div>
    </form>
  );
}

/** The range of the recording a new export sends: its ends, how long it plays and its cuts. */
function SentRange({ segments }: { segments: readonly Segment[] }) {
  const { startS, endS } = outerBounds({ segments });
  return (
    <div className="upload-field">
      <span>Range</span>
      <span className="upload-range num">
        <span className="num">
          {formatTimecode(startS, 1)} → {formatTimecode(endS, 1)}
        </span>{" "}
        · {joinedLength(segments).toFixed(1)} s{segments.length > 1 && ` · ${cutsLabel(segments)}`}
      </span>
    </div>
  );
}
