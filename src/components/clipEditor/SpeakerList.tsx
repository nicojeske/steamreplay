import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { Check, ChevronDown, ChevronRight, Sparkles, UserRoundPlus } from "lucide-react";
import type { Person } from "../../bindings";
import { acceptAll, addSpeaker, mergeSpeakers, setPerson, suggestionFor, type Doc, type OnClash, type Suggestion } from "../../lib/correctionModel";
import { Button, IconButton } from "../ui/Button";
import { Kbd } from "../ui/misc";
import { percent, speakerColor, speakerNumberName } from "./speakers";

type Props = {
  doc: Doc;
  labels: readonly string[];
  persons: readonly Person[];
  suggestions: Record<string, Suggestion>;
  /** The Speaker was split off or added in an editor: Fireshare has no voice to suggest from. */
  isAddedInEditor: (label: string) => boolean;
  nameOf: (label: string) => string;
  personName: (id: number) => string;
  /** Every change is an edit like any other: undoable and stored. */
  apply: (op: (doc: Doc) => Doc) => void;
  /** Flashes why a Merge was refused (the two Speakers' words overlap). */
  onClash: OnClash;
  /** Folded to one line with the Speakers' names. */
  folded: boolean;
  onFold: (folded: boolean) => void;
};

/**
 * A picked option keeps the focus on the select, where a letter key would pick another option
 * by its first letter (J would name the Speaker "Jonas"). Leave it, so the editor's keys work.
 */
const leave = (e: ChangeEvent<HTMLSelectElement>) => e.currentTarget.blur();

/**
 * The compact Speaker list: one line per Speaker with its number for 1–9, a Person picker that
 * names it ("Speaker n" while anonymous), Fireshare's suggestion with Accept (or why there is none)
 * and Merge… (asks which Person stays); Accept all and Add Speaker above. Folded, it is one line
 * with the names, which unfolds on a click.
 */
export function SpeakerList({ doc, labels, persons, suggestions, isAddedInEditor, nameOf, personName, apply, onClash, folded, onFold }: Props) {
  const pending = labels.filter((l) => suggestionFor(doc, suggestions, l)).length;
  if (folded) {
    const names = labels.map(nameOf).join(", ");
    return (
      <section className="speaker-list" aria-label="Speakers">
        <button type="button" className="speaker-fold" aria-expanded={false} title={names} onClick={() => onFold(false)}>
          <ChevronRight size={13} aria-hidden />
          <span className="section-label">Speakers</span>
          <span className="speaker-fold-names truncate">{names}</span>
        </button>
      </section>
    );
  }
  return (
    <section className="speaker-list" aria-label="Speakers">
      <div className="speaker-list-head">
        <button type="button" className="speaker-fold" aria-expanded title="Fold the speaker list" onClick={() => onFold(true)}>
          <ChevronDown size={13} aria-hidden />
          <span className="section-label">Speakers</span>
        </button>
        <span className="spacer" />
        <Button
          size="sm"
          variant="ghost"
          icon={<Sparkles size={13} />}
          disabled={!pending}
          onClick={() => apply((d) => acceptAll(d, suggestions))}
          title={`${pending ? `${pending} suggestion(s). ` : ""}Fireshare's voice model; nothing is named until you accept`}
        >
          Accept all suggestions
        </Button>
        <Button
          size="sm"
          variant="ghost"
          icon={<UserRoundPlus size={13} />}
          onClick={() => apply(addSpeaker)}
          title="A Speaker for a voice Scribe missed; move words to it with its number"
        >
          Add Speaker
        </Button>
      </div>
      {labels.map((l, i) => (
        <SpeakerRow
          key={l}
          doc={doc}
          label={l}
          index={i}
          labels={labels}
          persons={persons}
          suggestion={suggestionFor(doc, suggestions, l)}
          addedInEditor={isAddedInEditor(l)}
          nameOf={nameOf}
          personName={personName}
          apply={apply}
          onClash={onClash}
        />
      ))}
    </section>
  );
}

type RowProps = {
  doc: Doc;
  label: string;
  index: number;
  labels: readonly string[];
  persons: readonly Person[];
  suggestion: Suggestion | null;
  addedInEditor: boolean;
  nameOf: (label: string) => string;
  personName: (id: number) => string;
  apply: Props["apply"];
  onClash: OnClash;
};

function SpeakerRow({ doc, label, index, labels, persons, suggestion, addedInEditor, nameOf, personName, apply, onClash }: RowProps) {
  /** The Speaker this one is about to be merged into, and the Person that stays. */
  const [merge, setMerge] = useState<{ into: string; keep: number | null } | null>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  // The list scrolls; the question just asked must be in view.
  useEffect(() => {
    confirmRef.current?.scrollIntoView({ block: "nearest" });
  }, [merge?.into]);
  const mine = doc.persons[label] ?? null;
  const count = doc.words.filter((w) => w.speaker === label).length;
  /** "Speaker 2": how the Speaker shows while it has no Person. */
  const numbered = speakerNumberName(label);
  // A Person picked that the list doesn't have (it failed to load) still shows by name.
  const options = mine !== null && !persons.some((p) => p.id === mine) ? [...persons, { id: mine, name: personName(mine) }] : persons;
  const keepOptions = merge ? [...new Set([doc.persons[merge.into] ?? null, mine])] : [];

  return (
    <div className="speaker-row-wrap">
      <div className="speaker-row">
        <span
          className="speaker-row-key"
          style={{ visibility: index < 9 ? "visible" : "hidden" }}
          title={`Press ${index + 1} to move the selected words to this Speaker`}
        >
          <Kbd>{index + 1}</Kbd>
        </span>
        <span className="sl-swatch" style={{ background: speakerColor(label) }} />
        <select
          className={`select speaker-select speaker-person ${mine !== null ? "named" : ""}`}
          aria-label={`Person of ${nameOf(label)}`}
          title={`${nameOf(label)} · ${count} word(s)`}
          value={mine ?? ""}
          onChange={(e) => {
            const v = e.target.value;
            leave(e);
            apply((d) => setPerson(d, label, v === "" ? null : Number(v)));
          }}
        >
          <option value="">{mine === null ? numbered : `${numbered} (anonymous)`}</option>
          {options.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
              {suggestion?.personId === p.id ? ` (suggested ${percent(suggestion.score)})` : ""}
            </option>
          ))}
        </select>
        <span className="speaker-row-hint">
          {mine === null &&
            (suggestion ? (
              <>
                <span className="suggestion-chip truncate" title="Suggested by Fireshare's voice model; not part of the transcript until accepted">
                  {suggestion.name}? {percent(suggestion.score)}
                </span>
                <IconButton
                  label={`Accept: this Speaker is ${suggestion.name}`}
                  size="sm"
                  className="speaker-accept"
                  icon={<Check size={14} />}
                  onClick={() => apply((d) => setPerson(d, label, suggestion.personId))}
                />
              </>
            ) : (
              <span
                className="faint speaker-row-none"
                title={addedInEditor ? "Fireshare has no voice for a Speaker made here; name it by hand" : undefined}
              >
                {addedInEditor ? "no suggestion: new Speaker" : "no suggestion"}
              </span>
            ))}
        </span>
        <select
          className="select speaker-select speaker-merge"
          aria-label={`Merge ${nameOf(label)} into another Speaker`}
          value=""
          disabled={labels.length < 2}
          onChange={(e) => {
            const into = e.target.value;
            leave(e);
            if (into) setMerge({ into, keep: doc.persons[into] ?? mine });
          }}
        >
          <option value="">Merge…</option>
          {labels
            .filter((l) => l !== label)
            .map((l) => (
              <option key={l} value={l}>
                into {nameOf(l)}
              </option>
            ))}
        </select>
      </div>
      {merge && labels.includes(merge.into) && (
        <div className="speaker-merge-confirm" ref={confirmRef}>
          <span>
            Merge {nameOf(label)} into {nameOf(merge.into)}. Person that stays:
          </span>
          <select
            className="select speaker-select"
            aria-label="Person that stays"
            value={merge.keep ?? ""}
            onChange={(e) => {
              const v = e.target.value;
              leave(e);
              setMerge({ ...merge, keep: v === "" ? null : Number(v) });
            }}
          >
            {keepOptions.map((id) => (
              <option key={id ?? "anonymous"} value={id ?? ""}>
                {id === null ? "anonymous" : personName(id)}
              </option>
            ))}
          </select>
          <Button
            size="sm"
            variant="primary"
            onClick={() => {
              apply((d) => mergeSpeakers(d, label, merge.into, merge.keep, onClash));
              setMerge(null);
            }}
          >
            Merge
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setMerge(null)}>
            Cancel
          </Button>
        </div>
      )}
    </div>
  );
}
