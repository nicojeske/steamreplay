import type { ChangeEvent, MouseEvent } from "react";
import { DropdownMenu } from "radix-ui";
import { Check, ChevronRight, MoreHorizontal } from "lucide-react";
import type { Person } from "../../bindings";
import { mergeSpeakers, personsToKeep, setPerson, suggestionFor, type Doc, type OnClash, type Suggestion } from "../../lib/correctionModel";
import { speakerColor, speakerNumberName, wordCount } from "./speakers";
import { formatPercent } from "../../lib/format";

export type SpeakerHeaderProps = {
  doc: Doc;
  /** The Speakers in the order of the 1–9 keys. */
  labels: readonly string[];
  persons: readonly Person[];
  suggestions: Record<string, Suggestion>;
  /** The Speaker was split off or added in an editor: Fireshare has no voice to suggest from. */
  isAddedInEditor: (label: string) => boolean;
  nameOf: (label: string) => string;
  personName: (id: number) => string;
  editable: boolean;
  /** Every change is an edit like any other: undoable and stored. */
  apply: (op: (doc: Doc) => Doc) => void;
  /** Says why a merge was refused (the two Speakers' words overlap). */
  onClash: OnClash;
};

/** A click leaves the focus where it is, so the editor's keys go on working. */
const keepFocus = (e: MouseEvent) => e.preventDefault();

/**
 * What the header of Speaker `label`'s track holds: its number for the keys 1–9 in its colour, a
 * picker for the Person ("Speaker n" while anonymous), Fireshare's suggestion, which a click accepts,
 * and a menu to merge it into another Speaker. A `narrow` one shows only the
 * suggested name; its tooltip has the percentage.
 */
export function SpeakerHeader({ label, index, narrow, ...p }: SpeakerHeaderProps & { label: string; index: number; narrow: boolean }) {
  const { doc, persons, nameOf, personName, editable, apply } = p;
  const mine = doc.persons[label] ?? null;
  const suggestion = suggestionFor(doc, p.suggestions, label);
  const count = doc.words.filter((w) => w.speaker === label).length;
  const numbered = speakerNumberName(label);
  // A Person picked that the list doesn't have (it failed to load) still shows by name.
  const options = mine !== null && !persons.some((x) => x.id === mine) ? [...persons, { id: mine, name: personName(mine) }] : persons;
  const why = mine !== null || suggestion ? "" : p.isAddedInEditor(label) ? " · no suggestion, as Fireshare has no voice for a Speaker made here" : " · no suggestion from Fireshare";
  const onPick = (e: ChangeEvent<HTMLSelectElement>) => {
    const { value } = e.target;
    // With the focus on the select, a letter key would pick another Person by its first letter.
    e.currentTarget.blur();
    apply((d) => setPerson(d, label, value === "" ? null : Number(value)));
  };
  return (
    <>
      <span
        className="speaker-key num"
        style={index < 9 ? { background: speakerColor(label) } : { visibility: "hidden" }}
        title={`Press ${index + 1} to move the selected words to this Speaker`}
      >
        {index + 1}
      </span>
      <select
        className={`select speaker-person ${mine === null ? "is-anonymous" : ""}`}
        aria-label={`Person of ${nameOf(label)}`}
        title={`${nameOf(label)} · ${wordCount(count)}${why}`}
        value={mine ?? ""}
        disabled={!editable}
        onChange={onPick}
      >
        <option value="">{mine === null ? numbered : `${numbered} (anonymous)`}</option>
        {options.map((x) => (
          <option key={x.id} value={x.id}>
            {x.name}
            {suggestion?.personId === x.id ? ` (suggested ${formatPercent(suggestion.score)})` : ""}
          </option>
        ))}
      </select>
      {suggestion && (
        <button
          type="button"
          className="speaker-accept"
          disabled={!editable}
          title={`Fireshare's voice model suggests ${suggestion.name} (${formatPercent(suggestion.score)}). Click to accept.`}
          onMouseDown={keepFocus}
          onClick={() => apply((d) => setPerson(d, label, suggestion.personId))}
        >
          {!narrow && <Check size={12} aria-hidden />}
          <span className="truncate">{suggestion.name}?</span> {!narrow && <span className="num">{formatPercent(suggestion.score)}</span>}
        </button>
      )}
      <span className="spacer" />
      <MergeMenu {...p} from={label} />
    </>
  );
}

const Dot = ({ label }: { label: string }) => <span className="speaker-dot" style={{ background: speakerColor(label) }} />;

/** The ⋯ menu of a Speaker: merges it into another one, and asks which Person stays when both have one. */
function MergeMenu({ from, doc, labels, nameOf, personName, editable, apply, onClash }: Omit<SpeakerHeaderProps, "persons" | "suggestions" | "isAddedInEditor"> & { from: string }) {
  const merge = (into: string, keep: number | null) => apply((d) => mergeSpeakers(d, from, into, keep, onClash));
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className="btn btn-icon btn-ghost btn-sm"
          aria-label={`Merge ${nameOf(from)}`}
          title={labels.length < 2 ? "There is no other Speaker to merge with" : "Merge into another Speaker"}
          disabled={!editable || labels.length < 2}
        >
          <MoreHorizontal size={15} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="popover menu" align="start" sideOffset={4} collisionPadding={8}>
          <DropdownMenu.Label className="speaker-menu-label">Merge {nameOf(from)} into</DropdownMenu.Label>
          {labels
            .filter((l) => l !== from)
            .map((into) => {
              const keep = personsToKeep(doc, from, into);
              if (keep.length < 2) {
                return (
                  <DropdownMenu.Item key={into} className="menu-item" onSelect={() => merge(into, keep[0] ?? null)}>
                    <Dot label={into} /> {nameOf(into)}
                  </DropdownMenu.Item>
                );
              }
              return (
                <DropdownMenu.Sub key={into}>
                  <DropdownMenu.SubTrigger className="menu-item">
                    <Dot label={into} /> {nameOf(into)}
                    <span className="spacer" />
                    <ChevronRight size={14} aria-hidden />
                  </DropdownMenu.SubTrigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.SubContent className="popover menu" sideOffset={4} collisionPadding={8}>
                      <DropdownMenu.Label className="speaker-menu-label">Which Person stays?</DropdownMenu.Label>
                      {keep.map((id) => (
                        <DropdownMenu.Item key={id} className="menu-item" onSelect={() => merge(into, id)}>
                          {personName(id)}
                        </DropdownMenu.Item>
                      ))}
                    </DropdownMenu.SubContent>
                  </DropdownMenu.Portal>
                </DropdownMenu.Sub>
              );
            })}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
