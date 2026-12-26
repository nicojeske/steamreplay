import { useCallback, useMemo, useState } from "react";
import { defaultSpan, insertAfterSpan, spanOf, wouldClash, type Doc, type Word } from "../../lib/correctionModel";
import { menuEntries, type MenuAction, type MenuItem, type MenuTarget } from "../../lib/laneGeometry";
import { useShortcutKeys } from "../../lib/shortcuts";
import type { LaneMenu } from "./LaneContextMenu";
import { playSpan } from "./playback";
import type { LaneField } from "./SpeakerTracks";
import type { ClipSelection } from "./useClipSelection";
import type { LaneMenuRequest } from "./useTrackGestures";

/** Where a right-click landed: the words it acts on, the row's Speaker and the time. */
type Open = { x: number; y: number; target: MenuTarget; ids: string[]; label: string; t: number };

type Args = {
  doc: Doc | null;
  words: readonly Word[];
  labels: readonly string[];
  nameOf: (label: string) => string;
  editable: boolean;
  duration: number;
  setFlash: (message: string) => void;
  selection: ClipSelection;
  /** What the entries do (see `useLaneEditing`). */
  editing: {
    editWordOnLane: (id: string) => void;
    deleteSelection: (ids: string[]) => void;
    moveIds: (ids: string[], label: string | null) => void;
    setField: (field: LaneField) => void;
  };
};

/** The Speaker tracks' right-click menu: what it offers where, and what each entry does. */
export function useLaneMenu({ doc, words, labels, nameOf, editable, duration, setFlash, selection, editing }: Args) {
  const { selected, onSelectWord } = selection;
  const { editWordOnLane, deleteSelection, moveIds, setField } = editing;
  const [open, setOpen] = useState<Open | null>(null);
  // The words it acts on: the selection; a word outside it is selected first.
  const onLaneMenu = useCallback(
    (r: LaneMenuRequest) => {
      const ids = r.word ? (selected.has(r.word.id) ? [...selected] : [r.word.id]) : [];
      if (r.word && !selected.has(r.word.id)) onSelectWord(r.word);
      setOpen({ x: r.x, y: r.y, target: r.target, ids, label: r.label, t: r.t });
    },
    [selected, onSelectWord],
  );
  const splitKey = useShortcutKeys("splitSpeaker");
  const menu: LaneMenu | null = useMemo(() => {
    if (!open || !doc) return null;
    const blocked = (label: string | null) => label !== null && wouldClash(doc, open.ids, label);
    return { x: open.x, y: open.y, entries: menuEntries({ target: open.target, count: open.ids.length, labels, nameOf, editable, blocked, splitKey }) };
  }, [open, doc, labels, nameOf, editable, splitKey]);

  const noRoom = () => setFlash("No room there for a word");
  const actions: Record<MenuAction, (at: Open, item?: MenuItem) => void> = {
    edit: ({ ids }) => editWordOnLane(ids[0]),
    delete: ({ ids }) => deleteSelection(ids),
    move: ({ ids }, item) => item && moveIds(ids, item.speaker),
    insert: ({ ids }) => {
      const after = words.find((w) => w.id === ids[0]);
      const sp = doc && after ? insertAfterSpan(doc, after.id, duration) : null;
      if (after && sp) setField({ kind: "insert", label: after.speaker, ...sp, after: after.id });
      else noRoom();
    },
    play: ({ ids }) => {
      const picked = words.filter((w) => ids.includes(w.id));
      if (picked.length) {
        const { start, end } = spanOf(picked);
        playSpan(start, end);
      }
    },
    add: ({ label, t }) => {
      const sp = defaultSpan(words, label, t, duration);
      if (sp) setField({ kind: "draw", label, ...sp });
      else noRoom();
    },
  };
  const onPick = (id: MenuAction, item?: MenuItem) => {
    if (open && doc) actions[id](open, item);
  };
  return { menu, onLaneMenu, onPick, close: () => setOpen(null) };
}
