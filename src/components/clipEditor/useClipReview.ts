import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { commands, type ClipContext, type ClipReview, type Person } from "../../bindings";
import { createAutosaver, type Autosaver, type SaveState } from "../../lib/correctionAutosave";
import {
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
import { errorMessage, IpcError, unwrap } from "../../lib/ipc";
import { refreshReviewStates } from "../../state/reviewStates";

/** About a second and a half after the last edit. */
const AUTOSAVE_MS = 1500;

export const RESET_NOTICE =
  "The correction was reset (reverted, or replaced by a forced re-run on Fireshare). The editor reloaded the current transcript; your last edit was not saved.";

/** Fireshare's message for a refusal (missing edit rights, unknown clip), else what went wrong. */
const messageOf = (e: unknown) => (e instanceof IpcError ? e.message : errorMessage(e));

/**
 * Editor state for one clip on Fireshare: loads its Clip Context and the Persons, keeps the session
 * (doc + undo/redo) and stores every edit. On a clip with no Correction, naming Speakers goes through
 * the Speaker route; the first word or Speaker-label edit starts a Correction, and from then on
 * every edit autosaves as the whole Correction. A reset refusal reloads the clip and sets `notice`.
 * Mount it keyed by the clip.
 */
export function useClipReview(videoId: string) {
  const [ctx, setCtx] = useState<ClipContext | null>(null);
  const [persons, setPersons] = useState<Person[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [save, setSave] = useState<SaveState>({
    status: "idle",
    error: null,
    correctionId: null,
  });
  const [notice, setNotice] = useState<string | null>(null);
  const [review, setReview] = useState<ClipReview | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const sessionRef = useRef<Session | null>(null);
  const saverRef = useRef<Autosaver | null>(null);
  /** A Correction save was asked for since the last load. */
  const started = useRef(false);
  /** Names-only edits: one Speaker PUT per label, in order. */
  const names = useRef({ queue: Promise.resolve(), pending: 0 });
  /** Speaker labels whose name could not be stored. */
  const failedNames = useRef(new Set<string>());
  const alive = useRef(true);
  /** Counts loads; an answer to an older one is dropped. */
  const loadSeq = useRef(0);
  /** `load` itself, for the reset refusal's reload from inside a load. */
  const reload = useRef(() => {});

  // Fireshare reopens a reviewed or skipped clip when an edit is stored.
  const reopen = () =>
    setReview((r) => (r && (r.state === "reviewed" || r.state === "skipped") ? { ...r, state: "awaiting_review", by: null, automatic: false } : r));

  const load = useCallback(() => {
    saverRef.current?.dispose();
    const seq = ++loadSeq.current;
    // The Person picker; without it the Speakers can still be accepted and merged.
    unwrap(commands.fireshareSpeakers(videoId)).then(
      (list) => alive.current && seq === loadSeq.current && setPersons(list.persons),
      () => {},
    );
    unwrap(commands.fireshareClipContext(videoId)).then(
      (c) => {
        if (!alive.current || seq !== loadSeq.current) return;
        started.current = false;
        failedNames.current.clear();
        // An old Correction in which one Speaker overlaps itself is trimmed, so saving it is not
        // refused. The trim is no undo step and is stored only with the first edit.
        const s = startSession(trimSelfOverlaps(fromTranscript(c.transcript)));
        const correctionId = c.transcript?.correction?.id ?? null;
        sessionRef.current = s;
        saverRef.current = createAutosaver({
          send: (body) => unwrap(commands.fireshareSaveCorrection(videoId, body)),
          correctionId,
          delay: AUTOSAVE_MS,
          // An older load's saver may still answer after this one replaced it.
          onChange: (st) => {
            if (!alive.current || seq !== loadSeq.current) return;
            setSave(st);
            if (st.status === "saved") reopen();
          },
          onReset: () => {
            if (!alive.current || seq !== loadSeq.current) return;
            setNotice(RESET_NOTICE);
            reload.current();
          },
        });
        setLoadError(null);
        setCtx(c);
        setReview(c.review);
        setSession(s);
        setSave({ status: "idle", error: null, correctionId });
      },
      (e: unknown) => alive.current && seq === loadSeq.current && setLoadError(messageOf(e)),
    );
  }, [videoId]);

  useEffect(() => {
    reload.current = load;
  }, [load]);

  useEffect(() => {
    alive.current = true;
    load();
    const n = names.current;
    return () => {
      alive.current = false;
      // Store a waiting edit, then let the chips and the queue catch up.
      const saver = saverRef.current;
      saver?.flush();
      void Promise.all([saver?.settled(), n.queue]).then(() => refreshReviewStates());
    };
  }, [load]);

  /** Names-only edits, one PUT per Speaker, in order. Fireshare reopens a reviewed clip for each. */
  const sendNames = useCallback(
    (changed: Record<string, number | null>) => {
      const n = names.current;
      // A PUT sent for an older load must not touch the session that replaced it.
      const seq = loadSeq.current;
      const current = () => alive.current && seq === loadSeq.current;
      for (const [label, personId] of Object.entries(changed)) {
        n.pending += 1;
        setSave((st) => ({ ...st, status: "saving", error: null }));
        n.queue = n.queue
          .then(() => unwrap(commands.fireshareSetSpeakerPerson(videoId, label, personId)))
          .then(
            () => {
              n.pending -= 1;
              if (!current()) return;
              failedNames.current.delete(label);
              reopen();
              if (n.pending === 0) setSave((st) => (st.status === "error" ? st : { ...st, status: "saved" }));
            },
            (e: unknown) => {
              n.pending -= 1;
              if (!current()) return;
              failedNames.current.add(label);
              setSave((st) => ({
                ...st,
                status: "error",
                error: messageOf(e) || "Could not name the Speaker.",
              }));
            },
          );
      }
    },
    [videoId],
  );

  /** Stores the edit from `prev` to `next`: names-only through the Speaker route, else as the Correction. */
  const commit = useCallback(
    (next: Session, prev: Doc) => {
      sessionRef.current = next;
      setSession(next);
      const saver = saverRef.current;
      if (!saver) return;
      const route = saveRoute(prev, next.doc, started.current || saver.state().correctionId !== null);
      if (route.via === "speakers") return sendNames(route.names);
      started.current = true;
      saver.edit(toSave(next.doc));
    },
    [sendNames],
  );

  /**
   * Runs `op` on the latest doc; recorded for undo and autosaved. False when it changed nothing
   * (e.g. refused for a Crosstalk clash).
   */
  const apply = useCallback(
    (op: (doc: Doc) => Doc, mergeKey?: string): boolean => {
      const s = sessionRef.current;
      if (!s) return false;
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

  /** Sends a waiting edit now; resolves with the autosave's state once everything is stored (or refused). */
  const flushed = useCallback(async () => {
    const saver = saverRef.current;
    saver?.flush();
    const [st] = await Promise.all([saver?.settled(), names.current.queue]);
    return st;
  }, []);

  // Review actions store the edits first; each answer is the clip's new review section. Unless
  // the Correction is to be discarded anyway, they refuse when an edit or a name was not stored.
  const reviewAction = useCallback(
    async (call: () => Promise<void>, requireStored = true) => {
      setReviewBusy(true);
      setReviewError(null);
      try {
        const st = await flushed();
        if (requireStored && st?.status === "error") {
          throw new Error(`Your last edit was not saved (${st.error}). Redo it before changing the Review state.`);
        }
        if (requireStored && st?.status === "reset") {
          throw new Error("The correction was reset; the editor reloaded the transcript. Check it before changing the Review state.");
        }
        if (requireStored && failedNames.current.size > 0) {
          throw new Error("A Speaker name was not saved. Name the Speaker again before changing the Review state.");
        }
        await call();
      } catch (e) {
        if (alive.current) setReviewError(messageOf(e));
      } finally {
        if (alive.current) setReviewBusy(false);
        void refreshReviewStates();
      }
    },
    [flushed],
  );

  const setReviewed = useCallback(
    (on: boolean) =>
      reviewAction(async () => {
        const r = await unwrap(commands.fireshareSetReviewed(videoId, on));
        if (alive.current) setReview(r);
      }),
    [reviewAction, videoId],
  );

  /** Revert to Scribe: deletes the Correction and its reviewed mark, then reloads Scribe's transcript. */
  const revert = useCallback(
    () =>
      // The Correction is discarded, so an edit that failed to save does not matter.
      reviewAction(async () => {
        await unwrap(commands.fireshareRevertCorrection(videoId));
        if (alive.current) load();
      }, false),
    [reviewAction, videoId, load],
  );

  const speakers = useMemo(() => ctx?.transcript?.speakers ?? [], [ctx]);
  const suggestions = useMemo(() => suggestionsOf(ctx?.transcript ?? null), [ctx]);
  const addedInEditor = useCallback((label: string) => isAddedInEditor(speakers, label), [speakers]);

  return {
    ctx,
    persons,
    speakers,
    suggestions,
    isAddedInEditor: addedInEditor,
    loadError,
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
    flushed,
    setReviewed,
    revert,
  };
}

export type ClipReviewEditor = ReturnType<typeof useClipReview>;
