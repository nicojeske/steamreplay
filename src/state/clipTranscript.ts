// Where the open clip's transcript stands, and loading it once Fireshare has made it.

import type { ClipContext, ClipReviewState, StepStatus } from "../bindings";
import { keepPolling, useReviewStates } from "./reviewStates";

export type TranscriptState =
  | "loading"
  /** Fireshare did not answer, or refused. */
  | "loadFailed"
  | "transcribing"
  | "failed"
  /** Transcribed without a result, or never. */
  | "none"
  /** There is one, perhaps without words. */
  | "ready";

/** Why the clip can't be marked reviewed, for R to say; `null` if it can. */
export function whyNotReviewable(transcript: TranscriptState): string | null {
  switch (transcript) {
    case "ready":
      return null;
    case "loading":
      return "The transcript is still loading";
    case "loadFailed":
      return "The transcript could not be loaded, so there is nothing to mark reviewed";
    case "transcribing":
      return "Fireshare is still transcribing this clip";
    case "failed":
      return "The transcription failed, so there is nothing to mark reviewed";
    case "none":
      return "This clip has no transcript to mark reviewed";
  }
}

function withoutTranscript(scribe: StepStatus | null): TranscriptState {
  if (scribe === "pending" || scribe === "running") return "transcribing";
  return scribe === "failed" ? "failed" : "none";
}

/**
 * Follows clip `videoId` from load to load. While it has no transcript, the polled review states say
 * how the transcription goes on, and `reload` is called once they say it is done. A clip that has
 * one is never loaded again from here: that would cost an edit. The caller reports each load:
 * `loading`, then `loaded` or `loadFailed`; `onChange` gets every new state.
 */
export function followTranscript(videoId: string, { reload, onChange }: { reload: () => void; onChange: (state: TranscriptState) => void }) {
  const polled = () => useReviewStates.getState().states.get(videoId);
  let state: TranscriptState = "loading";
  /** The last answer about the transcription that counted. One from before a load is older than what the load says. */
  let seen: ClipReviewState | undefined;
  /** Ends the polling for this clip, while it is being transcribed. */
  let stopPolling: (() => void) | null = null;

  const set = (next: TranscriptState) => {
    if (next === "transcribing") stopPolling ??= keepPolling();
    else {
      stopPolling?.();
      stopPolling = null;
    }
    if (next === state) return;
    state = next;
    onChange(next);
  };

  const followPoll = () => {
    const answer = polled();
    if (!answer || answer === seen) return;
    if (state !== "transcribing" && state !== "failed" && state !== "none") return;
    seen = answer;
    if (answer.scribeStatus !== "done") set(withoutTranscript(answer.scribeStatus));
    else if (state !== "none") reload();
  };
  const unsubscribe = useReviewStates.subscribe(followPoll);

  return {
    loading() {
      seen = polled();
      if (state === "loadFailed") set("loading");
    },
    loaded(ctx: ClipContext) {
      set(ctx.transcript ? "ready" : withoutTranscript(ctx.steps.find((s) => s.name === "scribe")?.status ?? null));
      followPoll();
    },
    loadFailed: () => set("loadFailed"),
    stop() {
      unsubscribe();
      stopPolling?.();
      stopPolling = null;
    },
  };
}
