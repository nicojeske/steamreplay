/** The part of a `<video>` the span player uses (so a test can stand in for one). */
export type SpanVideo = EventTarget & {
  currentTime: number;
  paused: boolean;
  play: () => Promise<void> | void;
  pause: () => void;
};

export type SpanPlayer = {
  /** Seeks to `a`, plays, and pauses once the playhead reaches `b`. Replaces a span still playing. */
  play: (a: number, b: number) => void;
  /** The playhead is at `t` seconds: pauses when the span's end is reached. Call on every playhead update. */
  tick: (t: number) => void;
  /** Forgets a span still playing: the video plays on past its end. */
  cancel: () => void;
  /** Stops watching the video. */
  dispose: () => void;
};

/**
 * Plays one stretch of a video once: seek to its start, play, pause at its end. A user pause or
 * seek cancels the automatic pause, so the video then plays on. The player's own seek raises one
 * `seeking` event, which is counted so it does not cancel the span. Used by the panel's "Play
 * line", and meant for the lane's drop audition and "Play these words".
 */
export function createSpanPlayer(video: SpanVideo): SpanPlayer {
  // `ownSeek` is true until the event of our own seek arrives.
  let span: { end: number; ownSeek: boolean } | null = null;
  const cancel = () => {
    span = null;
  };
  const onSeeking = () => {
    if (!span) return;
    if (span.ownSeek) span.ownSeek = false;
    else span = null;
  };
  video.addEventListener("pause", cancel);
  video.addEventListener("ended", cancel);
  video.addEventListener("seeking", onSeeking);
  return {
    play(a, b) {
      // Setting the current time again may raise no `seeking`, so there is no own seek to wait for.
      const seeks = video.currentTime !== a;
      span = { end: b, ownSeek: seeks };
      if (seeks) video.currentTime = a;
      void Promise.resolve(video.play()).catch(() => {});
    },
    tick(t) {
      if (!span || span.ownSeek || t < span.end) return;
      span = null;
      video.pause();
    },
    cancel,
    dispose() {
      cancel();
      video.removeEventListener("pause", cancel);
      video.removeEventListener("ended", cancel);
      video.removeEventListener("seeking", onSeeking);
    },
  };
}
