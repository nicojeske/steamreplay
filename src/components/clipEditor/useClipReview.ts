import { useCallback, useEffect, useRef, useState } from "react";
import { commands, type ClipContext, type ClipReview } from "../../bindings";
import { createAutosaver, type Autosaver, type SaveState } from "../../lib/correctionAutosave";
import { canUndo, fromTranscript, record, startSession, toSave, undo, type Doc, type Session } from "../../lib/correctionModel";
import { errorMessage, IpcError, unwrap } from "../../lib/ipc";
import { refreshReviewStates } from "../../state/reviewStates";

/** About a second and a half after the last edit. */
const AUTOSAVE_MS = 1500;

export const RESET_NOTICE =
  "The correction was reset (reverted, or replaced by a forced re-run on Fireshare). The editor reloaded the current transcript; your last edit was not saved.";

/** Fireshare's message for a refusal (missing edit rights, unknown clip), else what went wrong. */
const messageOf = (e: unknown) => (e instanceof IpcError ? e.message : errorMessage(e));

/**
 * Editor state for one clip on Fireshare: loads its Clip Context, keeps the session (doc + undo)
 * and autosaves every edit as the whole Correction. A reset refusal reloads the clip and sets
 * `notice`. Mount it keyed by the clip.
 */
export function useClipReview(videoId: string) {
  const [ctx, setCtx] = useState<ClipContext | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [save, setSave] = useState<SaveState>({ status: "idle", error: null, correctionId: null });
  const [notice, setNotice] = useState<string | null>(null);
  const [review, setReview] = useState<ClipReview | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const sessionRef = useRef<Session | null>(null);
  const saverRef = useRef<Autosaver | null>(null);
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
    unwrap(commands.fireshareClipContext(videoId)).then(
      (c) => {
        if (!alive.current || seq !== loadSeq.current) return;
        const s = startSession(fromTranscript(c.transcript));
        const correctionId = c.transcript?.correction?.id ?? null;
        sessionRef.current = s;
        saverRef.current = createAutosaver({
          send: (body) => unwrap(commands.fireshareSaveCorrection(videoId, body)),
          correctionId,
          delay: AUTOSAVE_MS,
          onChange: (st) => {
            if (!alive.current) return;
            setSave(st);
            if (st.status === "saved") reopen();
          },
          onReset: () => {
            if (!alive.current) return;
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
    return () => {
      alive.current = false;
      // Store a waiting edit, then let the chips and the queue catch up.
      const saver = saverRef.current;
      if (saver) {
        saver.flush();
        void saver.settled().then(() => refreshReviewStates());
      }
    };
  }, [load]);

  const commit = (next: Session) => {
    sessionRef.current = next;
    setSession(next);
    saverRef.current?.edit(toSave(next.doc));
  };

  /** Runs `op` on the latest doc; recorded for undo and autosaved. */
  const apply = useCallback((op: (doc: Doc) => Doc) => {
    const s = sessionRef.current;
    if (!s) return;
    const next = record(s, op(s.doc));
    if (next !== s) commit(next);
  }, []);

  const undoLast = useCallback(() => {
    const s = sessionRef.current;
    if (s && canUndo(s)) commit(undo(s));
  }, []);

  /** Sends a waiting edit now; resolves once it is stored (or refused). */
  const flushed = useCallback(async () => {
    const saver = saverRef.current;
    if (!saver) return;
    saver.flush();
    await saver.settled();
  }, []);

  // Review actions store the edits first; each answer is the clip's new review section.
  const reviewAction = useCallback(
    async (call: () => Promise<void>) => {
      setReviewBusy(true);
      setReviewError(null);
      try {
        await flushed();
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
      reviewAction(async () => {
        await unwrap(commands.fireshareRevertCorrection(videoId));
        if (alive.current) load();
      }),
    [reviewAction, videoId, load],
  );

  return {
    ctx,
    loadError,
    doc: session?.doc ?? null,
    canUndo: session !== null && canUndo(session),
    save,
    notice,
    dismissNotice: () => setNotice(null),
    review,
    reviewBusy,
    reviewError,
    apply,
    undo: undoLast,
    flushed,
    setReviewed,
    revert,
  };
}

export type ClipReviewEditor = ReturnType<typeof useClipReview>;
