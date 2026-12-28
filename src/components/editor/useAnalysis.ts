import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Channel } from "@tauri-apps/api/core";
import {
  commands,
  type Progress,
  type SessionDetail,
  type Spike,
  type SpikeParams,
  type WaveformMeta,
} from "../../bindings";
import { IpcError, errorMessage, unwrap } from "../../lib/ipc";
import { movedMoments } from "../../lib/momentMarks";
import { paramsEqual } from "../../lib/spikeTuning";
import { goneSince } from "../../lib/trackLanes";
import { recordingTiles } from "../../lib/waveform";
import { toast } from "../../state/toasts";
import { useView } from "../../state/view";

/** The laughter model's job (M15). Loudness is shown until it is `ready`. */
export type LaughStatus =
  | { kind: "idle" }
  | { kind: "running"; fraction: number | null }
  | { kind: "ready" }
  /** The model is missing or broken: loudness only. */
  | { kind: "unavailable"; message: string }
  | { kind: "failed"; message: string };

/** Which ranking the list, the timeline and the lane show. */
export type Detector = "laughter" | "loudness";

export type AnalysisStatus =
  | { kind: "running"; fraction: number | null }
  | { kind: "ready"; meta: WaveformMeta }
  | { kind: "cancelled" }
  | { kind: "failed"; message: string };

/** What is said of an analysis that stopped without a result. */
export const stoppedText = (status: Extract<AnalysisStatus, { kind: "failed" | "cancelled" }>) =>
  status.kind === "failed" ? `Analysis failed: ${status.message}` : "Analysis cancelled";

/** At most one spike request per this many ms while a slider moves (the last value always runs). */
const SPIKES_THROTTLE_MS = 150;
/** The game's preset is saved this long after the last change. */
const SAVE_DELAY_MS = 1000;

export type Analysis = ReturnType<typeof useAnalysis>;

/** Runs the audio analysis of a session, then the laughter model, and keeps the moments in sync with
 * the tuning. Laughs replace the loud moments once the model is done (M15). */
export function useAnalysis(detail: SessionDetail) {
  const id = detail.summary.id;
  const appId = detail.summary.appId;
  const { first, last } = detail.chunks;
  const hasMedia = detail.summary.durationS > 0;
  const [status, setStatus] = useState<AnalysisStatus>({ kind: "running", fraction: null });
  const [attempt, setAttempt] = useState(0);
  const [params, setParams] = useState<SpikeParams | null>(null);
  /** The moments as they were found, and the first chunk of the Mix they were found in: its time 0. */
  const [found, setFound] = useState<{ spikes: Spike[]; firstChunk: number }>({ spikes: [], firstChunk: first });
  const [busy, setBusy] = useState(false);
  const cacheSeq = useView((s) => s.cacheSeq);
  /** Ends the audio analysis under way. */
  const cancelRef = useRef<(() => void) | null>(null);
  const paramsRef = useRef(params);
  // Keyed by session, so the previous session's laughter never shows.
  const [laughState, setLaughState] = useState<{ id: string; status: LaughStatus }>({ id, status: { kind: "idle" } });
  const [laughAttempt, setLaughAttempt] = useState(0);
  const laugh: LaughStatus = laughState.id === id ? laughState.status : { kind: "idle" };
  const detector: Detector = laugh.kind === "ready" ? "laughter" : "loudness";
  const detectorRef = useRef(detector);
  useEffect(() => {
    paramsRef.current = params;
    detectorRef.current = detector;
  });

  useEffect(() => {
    if (!hasMedia) return;
    const jobId = crypto.randomUUID();
    let active = true;
    // At once, whatever the job still answers: it may be done or not have started yet.
    cancelRef.current = () => {
      if (!active) return;
      active = false;
      setStatus({ kind: "cancelled" });
      void commands.cancelJob(jobId);
    };
    const progress = new Channel<Progress>();
    progress.onmessage = (p) => active && setStatus({ kind: "running", fraction: p.fraction });
    unwrap(commands.analyzeAudio(id, null, jobId, progress))
      .then(async (meta) => {
        const p = await unwrap(commands.getSpikeParams(appId));
        const spikes = await unwrap(commands.getSpikes(id, p));
        if (!active) return;
        useView.getState().setDuration(meta.durationS);
        setParams(p);
        setFound({ spikes, firstChunk: meta.firstChunk });
        setStatus({ kind: "ready", meta });
      })
      .catch((e: unknown) => {
        if (!active) return;
        if (e instanceof IpcError && e.kind === "cancelled") {
          setStatus({ kind: "cancelled" });
        } else {
          setStatus({ kind: "failed", message: errorMessage(e) });
        }
      });
    return () => {
      active = false;
      void commands.cancelJob(jobId);
    };
  }, [id, appId, first, last, attempt, cacheSeq, hasMedia]);

  // --- laughter (M15) -----------------------------------------------------------------------

  // A new object after every audio analysis, which also resets the list to the loud moments.
  const audioMeta = status.kind === "ready" ? status.meta : null;
  useEffect(() => {
    if (!audioMeta) return;
    const jobId = crypto.randomUUID();
    let active = true;
    const set = (s: LaughStatus) => active && setLaughState({ id, status: s });
    set({ kind: "running", fraction: null });
    const progress = new Channel<Progress>();
    progress.onmessage = (p) => set({ kind: "running", fraction: p.fraction });
    unwrap(commands.analyzeLaughter(id, jobId, progress))
      .then(async () => {
        const p = paramsRef.current ?? (await unwrap(commands.getSpikeParams(appId)));
        const spikes = await unwrap(commands.getLaughs(id, p));
        if (!active) return;
        // The ranks changed; the old index would point at another moment.
        useView.getState().selectSpike(null);
        setFound({ spikes, firstChunk: audioMeta.firstChunk });
        set({ kind: "ready" });
      })
      .catch((e: unknown) => {
        if (!active) return;
        if (e instanceof IpcError && e.kind === "cancelled") set({ kind: "idle" });
        else if (e instanceof IpcError && e.kind === "model") set({ kind: "unavailable", message: e.message });
        else set({ kind: "failed", message: errorMessage(e) });
      });
    return () => {
      active = false;
      void commands.cancelJob(jobId);
    };
  }, [id, appId, audioMeta, laughAttempt]);

  // --- live re-detection ---------------------------------------------------------------------

  const reqSeq = useRef(0);
  const fetchTimer = useRef(0);
  const lastFetch = useRef(0);
  /** When the first change since the last redraw happened, for the dev timing log. */
  const inputAt = useRef<number | null>(null);

  const fetchSpikes = useCallback(
    (p: SpikeParams) => {
      const run = () => {
        lastFetch.current = performance.now();
        const n = ++reqSeq.current;
        setBusy(true);
        const request = detectorRef.current === "laughter" ? commands.getLaughs(id, p) : commands.getSpikes(id, p);
        unwrap(request)
          .then((found) => {
            if (n !== reqSeq.current) return; // a newer request is on its way
            // Of the same analysis as the ones before: a new one brings its own.
            setFound((before) => ({ ...before, spikes: found }));
            setBusy(false);
            // The ranks changed; the old index would point at another region.
            useView.getState().selectSpike(null);
            const t0 = inputAt.current;
            inputAt.current = null;
            if (import.meta.env.DEV && t0 !== null) {
              // Two frames: the timeline redraws in the frame after React commits.
              requestAnimationFrame(() =>
                requestAnimationFrame(() =>
                  console.debug(`spike tuning: ${found.length} ${detectorRef.current} moments, input → redraw ${(performance.now() - t0).toFixed(0)} ms`),
                ),
              );
            }
          })
          .catch((e: unknown) => {
            if (n === reqSeq.current) setBusy(false);
            toast.error(e);
          });
      };
      window.clearTimeout(fetchTimer.current);
      const wait = lastFetch.current + SPIKES_THROTTLE_MS - performance.now();
      if (wait <= 0) run();
      else fetchTimer.current = window.setTimeout(run, wait);
    },
    [id],
  );

  // Saving: debounced, and flushed when the session closes.
  const pendingSave = useRef<SpikeParams | null>(null);
  const saveTimer = useRef(0);
  const flushSave = useCallback(async () => {
    window.clearTimeout(saveTimer.current);
    const p = pendingSave.current;
    pendingSave.current = null;
    if (p) await unwrap(commands.setSpikeParams(appId, p)).catch(toast.error);
  }, [appId]);

  useEffect(
    () => () => {
      window.clearTimeout(fetchTimer.current);
      void flushSave();
    },
    [flushSave],
  );

  const changeParams = (p: SpikeParams) => {
    inputAt.current ??= performance.now();
    setParams(p);
    fetchSpikes(p);
    pendingSave.current = p;
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => void flushSave(), SAVE_DELAY_MS);
  };

  /** Loads the game's params again (after a reset or a settings change) and re-detects if they changed. */
  const reloadParams = useCallback(async () => {
    try {
      await flushSave();
      const p = await unwrap(commands.getSpikeParams(appId));
      if (paramsRef.current && paramsEqual(paramsRef.current, p)) return;
      setParams(p);
      fetchSpikes(p);
    } catch (e) {
      toast.error(e);
    }
  }, [appId, fetchSpikes, flushSave]);

  const resetParams = async () => {
    pendingSave.current = null;
    window.clearTimeout(saveTimer.current);
    try {
      await unwrap(commands.setSpikeParams(appId, null));
    } catch (e) {
      toast.error(e);
    }
    await reloadParams();
  };

  // The defaults or the game presets may have changed in the settings.
  useEffect(
    () =>
      useView.subscribe((s, prev) => {
        if (s.settingsSeq !== prev.settingsSeq && paramsRef.current) void reloadParams();
      }),
    [reloadParams],
  );

  const tiles = useMemo(() => (status.kind === "ready" ? recordingTiles(id, status.meta) : null), [id, status]);

  // After a trim they are of the old footage until the Mix is analysed again, which can also fail or be cancelled.
  const segS = detail.mpd?.segmentDurationS ?? 3;
  const spikes = useMemo(() => movedMoments(found.spikes, goneSince(found, { first }, segS)), [found, first, segS]);

  return {
    status,
    laugh,
    /** Laughter once the model is done, loudness until then or without the model. */
    detector,
    retryLaugh: () => setLaughAttempt((a) => a + 1),
    tiles,
    params,
    spikes,
    /** A spike request with the current params is still running. */
    busy,
    changeParams,
    resetParams: () => void resetParams(),
    retry: () => {
      setStatus({ kind: "running", fraction: null });
      setAttempt((a) => a + 1);
    },
    cancel: () => cancelRef.current?.(),
  };
}
