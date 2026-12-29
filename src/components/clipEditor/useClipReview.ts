import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { commands, type ClipContext, type ClipReview, type Person } from "../../bindings";
import { createSavers, discard, dispose, flush, isDirty, settled, storeForReview, type Savers } from "../../lib/clipSavers";
import { loadedTranscription, type SaveState } from "../../lib/correctionAutosave";
import {
  adoptSession,
  canRedo,
  canUndo,
  fromTranscript,
  isAddedInEditor,
  record,
  redo,
  saveRoute,
  startSession,
  suggestionsOf,
  toSave,
  trimSelfOverlaps,
  undo,
  type Doc,
  type Session,
} from "../../lib/correctionModel";
import { failedTo, told, type Told } from "../../lib/failure";
import { IpcError, type Result } from "../../lib/ipc";
import { refusalNotice } from "../../lib/refusal";
import { joinStates } from "../../lib/saver";
import { setClipEdits } from "../../state/clipEditor";
import { followTranscript, type TranscriptState } from "../../state/clipTranscript";
import { askingItsServer, fireshareCall } from "../../state/fireshare";
import { refreshReviewStates } from "../../state/reviewStates";

/** About a second and a half after the last edit. */
const AUTOSAVE_MS = 1500;

/** A Fireshare command about the open clip, sent only to the server it is from. */
const ask = <T,>(url: string, command: () => Promise<Result<T>>): Promise<T> => askingItsServer(url, () => fireshareCall(command()));

/** An open word field saves its text when it loses the focus. */
const finishTyping = () => {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
};


/**
 * Editor state for one clip on Fireshare: loads its Clip Context and the Persons, keeps the session
 * (doc + undo/redo) and stores every edit. On a clip with no Correction, naming Speakers goes through
 * the Speaker route; the first word or Speaker-label edit starts a Correction, and from then on
 * every edit autosaves as the whole Correction. An edit is kept until Fireshare has it; `clipEditor.ts`
 * is told, so that leaving can ask. A save refused because the Correction was reset, or because the
 * clip was changed or transcribed again since it was loaded, reloads the clip as a new session and sets `notice`. Without a
 * transcript there is no doc, so nothing to edit; one that arrives later is loaded by itself
 * (`followTranscript`). Mount it keyed by the clip.
 */
export function useClipReview(videoId: string, url: string) {
  const [ctx, setCtx] = useState<ClipContext | null>(null);
  const [persons, setPersons] = useState<Person[]>([]);
  const [loadError, setLoadError] = useState<Told | null>(null);
  const [transcript, setTranscript] = useState<TranscriptState>("loading");
  const [session, setSession] = useState<Session | null>(null);
  const [save, setSave] = useState<SaveState>({
    status: "idle",
    error: null,
    correctionId: null,
  });
  const [notice, setNotice] = useState<string | null>(null);
  const [review, setReview] = useState<ClipReview | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);
  /** `unsaved`: refused only because an edit was not stored yet, so it is void once that is done. */
  const [reviewError, setReviewError] = useState<(Told & { unsaved: boolean }) | null>(null);
  const sessionRef = useRef<Session | null>(null);
  /** `null` while the clip loads: there is nothing to edit then. */
  const savers = useRef<Savers | null>(null);
  /** A Correction save was asked for since the last load. */
  const started = useRef(false);
  /** Somebody else into whose Correction a name of this account was written since the last load. */
  const otherSavedBy = useRef<string | null>(null);
  const alive = useRef(true);
  /** Counts loads; an answer to an older one is dropped. */
  const loadSeq = useRef(0);
  /** `load` itself, for a reload from inside a load: after a refusal, or once there is a transcript. */
  const reload = useRef(() => {});
  const follower = useRef<ReturnType<typeof followTranscript> | null>(null);

  // Fireshare reopens a reviewed or skipped clip when an edit is stored.
  const reopen = () =>
    setReview((r) => (r && (r.state === "reviewed" || r.state === "skipped") ? { ...r, state: "awaiting_review", by: null, automatic: false } : r));

  /** Fireshare refused a save or a revert: says why and loads the clip as it is now. */
  const reloadAfter = useCallback((refusal: IpcError, outcome?: string) => {
    setNotice(refusalNotice(refusal, otherSavedBy.current, outcome));
    reload.current();
    // The refused version goes: nothing typed into it may land in the one that is loaded.
    finishTyping();
    sessionRef.current = null;
    setSession(null);
  }, []);

  const load = useCallback(() => {
    if (savers.current) dispose(savers.current);
    savers.current = null;
    setClipEdits(null);
    follower.current?.loading();
    const seq = ++loadSeq.current;
    const current = () => alive.current && seq === loadSeq.current;
    // The Person picker; without it the Speakers can still be accepted and merged.
    ask(url, () => commands.fireshareSpeakers(videoId)).then(
      (list) => current() && setPersons(list.persons),
      () => {},
    );
    ask(url, () => commands.fireshareClipContext(videoId)).then(
      (c) => {
        if (!current()) return;
        started.current = false;
        otherSavedBy.current = null;
        // An old Correction in which one Speaker overlaps itself is trimmed, so saving it is not
        // refused. The trim is no undo step and is stored only with the first edit.
        const s = c.transcript ? startSession(trimSelfOverlaps(fromTranscript(c.transcript))) : null;
        sessionRef.current = s;
        // A disposed saver calls nothing back, so these act on the clip as loaded here.
        const both: Savers = createSavers({
          correction: c.transcript?.correction ?? null,
          transcription: loadedTranscription(c.transcript),
          persons: s?.doc.persons ?? {},
          fromTracks: c.transcript?.fromTracks ?? false,
          delay: AUTOSAVE_MS,
          sendName: async (label, personId) => {
            const named = await ask(url, () => commands.fireshareSetSpeakerPerson(videoId, label, personId));
            if (!current()) return;
            // The first one counts: a later name is written over our own.
            otherSavedBy.current ??= named.previousSavedBy;
            reopen();
          },
          sendCorrection: async (save) => {
            const answer = await ask(url, () => commands.fireshareSaveCorrection(videoId, save));
            if (current()) reopen();
            return answer;
          },
          onChange: () => report(),
          onKept: (adopt) => {
            if (!current() || !sessionRef.current) return;
            sessionRef.current = adoptSession(sessionRef.current, adopt);
            setSession(sessionRef.current);
          },
          onRefused: reloadAfter,
        });
        const { correction, names } = both;
        const report = () => {
          const { correctionId, ...own } = correction.state();
          const state = joinStates(own, names.state());
          const stored = !isDirty(both);
          setSave({ ...state, correctionId });
          if (stored) setReviewError((e) => (e?.unsaved ? null : e));
          setClipEdits({ stored, error: state.error, lost: state.status === "refused", finishTyping, flush: () => flush(both), discard: () => discard(both) });
        };
        savers.current = both;
        setLoadError(null);
        setCtx(c);
        setReview(c.review);
        setSession(s);
        report();
        follower.current?.loaded(c);
      },
      (e: unknown) => {
        if (!current()) return;
        // Without a saver, edits to what an earlier load showed would go nowhere.
        sessionRef.current = null;
        setSession(null);
        setSave({ status: "idle", error: null, correctionId: null });
        setLoadError(told(e));
        follower.current?.loadFailed();
      },
    );
  }, [videoId, url, reloadAfter]);

  useEffect(() => {
    reload.current = load;
  }, [load]);

  /** Retry after a failed load: the failure is gone while the clip loads again. */
  const retryLoad = useCallback(() => {
    setLoadError(null);
    load();
  }, [load]);

  useEffect(() => {
    alive.current = true;
    const mine = followTranscript(videoId, { reload: () => reload.current(), onChange: setTranscript });
    follower.current = mine;
    load();
    return () => {
      alive.current = false;
      mine.stop();
      const s = savers.current;
      savers.current = null;
      // `leaveClip` had the last edit stored or discarded. If the editor goes some other way, send it now.
      if (s) {
        flush(s);
        dispose(s);
      }
      setClipEdits(null);
      // Let the chips and the queue catch up.
      if (s) void settled(s).then(() => refreshReviewStates());
    };
  }, [load, videoId]);

  /** Stores the edit from `prev` to `next`: names-only through the Speaker route, else as the Correction. */
  const commit = useCallback(
    (next: Session, prev: Doc) => {
      const s = savers.current;
      if (!s) return;
      sessionRef.current = next;
      setSession(next);
      const route = saveRoute(prev, next.doc, started.current || s.correction.state().correctionId !== null);
      if (route.via === "speakers") return s.names.edit(route.names);
      started.current = true;
      s.correction.edit(toSave(next.doc));
      // The Correction has every name, also one that was not stored yet.
      s.names.drop();
    },
    [],
  );

  /**
   * Runs `op` on the latest doc; recorded for undo and autosaved. False when it changed nothing
   * (e.g. refused for a Crosstalk clash).
   */
  const apply = useCallback(
    (op: (doc: Doc) => Doc, mergeKey?: string): boolean => {
      const s = sessionRef.current;
      if (!s || !savers.current) return false;
      const next = record(s, op(s.doc), mergeKey);
      if (next === s) return false;
      commit(next, s.doc);
      return true;
    },
    [commit],
  );

  const undoLast = useCallback(() => {
    const s = sessionRef.current;
    if (s && canUndo(s)) commit(undo(s), s.doc);
  }, [commit]);

  const redoLast = useCallback(() => {
    const s = sessionRef.current;
    if (s && canRedo(s)) commit(redo(s), s.doc);
  }, [commit]);

  /** Sends a failed save now, without waiting for the next try. */
  const retry = useCallback(() => {
    if (savers.current) flush(savers.current);
  }, []);

  // Review actions store the edits first; each answer is the clip's new review section. Unless
  // the Correction is to be discarded anyway, they refuse when an edit or a name was not stored.
  const reviewAction = useCallback(async (what: string, call: () => Promise<void>, requireStored = true) => {
    const s = savers.current;
    // The clip is still loading, perhaps again after a refusal: it has not been seen yet.
    if (!s) return;
    setReviewBusy(true);
    setReviewError(null);
    const refuse = (message: string, unsaved: boolean) => alive.current && setReviewError({ message, details: undefined, unsaved });
    try {
      // A closed editor has no savers, so its own are not the open ones any more.
      const stored = await storeForReview(s, () => savers.current, requireStored);
      if (stored === "gone") return;
      if (stored === "refused") {
        const left = requireStored ? "The Review state was not changed" : "Nothing was reverted";
        refuse(`${left}. Check the version the editor loaded first.`, false);
        return;
      }
      if (stored === "unsaved") {
        refuse("Your last edit is not saved yet, so the Review state was not changed.", true);
        return;
      }
      await call();
    } catch (e) {
      const { message, details } = failedTo(what, e);
      if (alive.current) setReviewError({ message, details, unsaved: false });
    } finally {
      if (alive.current) setReviewBusy(false);
      void refreshReviewStates();
    }
  }, []);

  const setReviewed = useCallback(
    (on: boolean) =>
      reviewAction(on ? "mark the clip reviewed" : "unmark the clip", async () => {
        const r = await ask(url, () => commands.fireshareSetReviewed(videoId, on));
        if (alive.current) setReview(r);
      }),
    [reviewAction, videoId, url],
  );

  /** Revert to Scribe: deletes the Correction and its reviewed mark, then reloads Scribe's transcript. */
  const revert = useCallback(
    () =>
      // The Correction is discarded, so an edit that failed to save does not matter.
      reviewAction("revert to Scribe", async () => {
        // A save repeated meanwhile would find the Correction gone, or start a new one.
        const s = savers.current;
        s?.correction.hold();
        s?.names.hold();
        const base = s?.correction.base();
        // A Fireshare that keeps no revisions is told none.
        const revision = base?.revision;
        try {
          await ask(url, () => commands.fireshareRevertCorrection(videoId, revision == null ? null : { id: base!.id, revision }));
        } catch (e) {
          if (e instanceof IpcError && e.kind === "correctionOutdated") {
            if (alive.current) reloadAfter(e, "nothing was reverted");
            return;
          }
          s?.correction.release();
          s?.names.release();
          throw e;
        }
        if (alive.current) load();
      }, false),
    [reviewAction, videoId, url, load, reloadAfter],
  );

  const speakers = useMemo(() => ctx?.transcript?.speakers ?? [], [ctx]);
  const suggestions = useMemo(() => suggestionsOf(ctx?.transcript ?? null), [ctx]);
  const addedInEditor = useCallback((label: string) => isAddedInEditor(speakers, label), [speakers]);

  return {
    ctx,
    /** Where the transcript stands; `doc` is there while it is "ready". */
    transcript,
    persons,
    speakers,
    suggestions,
    isAddedInEditor: addedInEditor,
    loadError,
    retryLoad,
    doc: session?.doc ?? null,
    canUndo: session !== null && canUndo(session),
    canRedo: session !== null && canRedo(session),
    save,
    notice,
    dismissNotice: () => setNotice(null),
    review,
    reviewBusy,
    reviewError,
    apply,
    undo: undoLast,
    redo: redoLast,
    retry,
    setReviewed,
    revert,
  };
}

export type ClipReviewEditor = ReturnType<typeof useClipReview>;
