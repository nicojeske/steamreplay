import { commands, type DirectInfo, type PreviewInfo, type TrackChunks } from "../bindings";
import { chunkUrl, previewUrl } from "./replay";
import { piecesOf } from "./segmentPieces";

/** Fetch the next segment when less than this is buffered ahead of the playhead. */
const AHEAD_S = 8;
/** Buffered data further behind the playhead is removed. */
const KEEP_BEHIND_S = 60;
/** How long after a pause a `play` that nothing here asked for is undone (ms). */
const PAUSE_HOLD_MS = 1500;
/** A video that has not moved yet counts as standing at any time before this (s). */
const AT_START_S = 0.1;
/** So far into the first segment behind missing ones, where the sound has started too: `snap` leaves that alone. */
const BEHIND_GAP_S = 0.05;
/** Times closer than this are the same place; `snap` moves by at least as much. */
const SAME_S = 0.0005;

const isQuota = (e: unknown) => e instanceof DOMException && e.name === "QuotaExceededError";

export type PlayerStatus = { kind: "idle" } | { kind: "loading" } | { kind: "error"; message: string };

/** What the player appends. Segment `s` covers video time `[s·segS, (s+1)·segS)`. */
export type Source = {
  kind: "original" | "transcode";
  segS: number;
  count: number;
  /** One SourceBuffer per type. */
  mimes: string[];
  /** Init segment per SourceBuffer, appended once per MediaSource. */
  init: string[] | null;
  /** `SourceBuffer.timestampOffset`. */
  offset: number;
  /** One URL per SourceBuffer, or null for a segment known to be missing. */
  urls: (s: number) => string[] | null;
};

/** Steam's original chunks (M11): one segment per chunk, separate video and audio buffers. */
export function originalSource(id: string, d: DirectInfo): Source {
  const kinds = d.audioMime ? (["v", "a"] as const) : (["v"] as const);
  const missing = new Set(d.missing);
  return {
    kind: "original",
    segS: d.chunkS,
    count: d.count,
    mimes: d.audioMime ? [d.videoMime, d.audioMime] : [d.videoMime],
    init: kinds.map((k) => chunkUrl(id, k, "init")),
    // The chunks carry the time since the recording started.
    offset: -d.v0,
    urls: (s) => (missing.has(d.first + s) ? null : kinds.map((k) => chunkUrl(id, k, d.first + s))),
  };
}

/** The chunks of one of Nightcap's Tracks, whose times are those of the video's chunks. */
export function trackSource(id: string, t: TrackChunks, stream: 2 | 3 | 4 | 5): Source {
  const missing = new Set(t.missing);
  return {
    kind: "original",
    segS: t.chunkS,
    count: t.count,
    mimes: [t.mime],
    init: [chunkUrl(id, stream, "init")],
    offset: -t.v0,
    urls: (s) => (missing.has(t.first + s) ? null : [chunkUrl(id, stream, t.first + s)]),
  };
}

/** Transcoded H.264 segments (M4); they already carry video time. */
export function transcodeSource(id: string, info: PreviewInfo): Source {
  return {
    kind: "transcode",
    segS: info.segmentS,
    count: info.count,
    mimes: [info.mime],
    init: null,
    offset: 0,
    urls: (s) => [previewUrl(id, s)],
  };
}

/** True when this webview can play the original video. */
export function canPlayOriginal(d: DirectInfo) {
  return typeof MediaSource !== "undefined" && [d.videoMime, d.audioMime].every((m) => m === null || MediaSource.isTypeSupported(m));
}

type Options = {
  id: string;
  source: Source;
  onStatus: (s: PlayerStatus) => void;
};

class Stale extends Error {}

/**
 * Plays a `Source` through one MediaSource with one `SourceBuffer` per stream (`segments` mode).
 *
 * Segments are only ever appended in increasing order, as one contiguous run. Appending an
 * earlier segment after a later one made WebKitGTK drop the later segment's first GOP (the
 * segments overlap by one frame), so a seek outside the buffer clears everything and starts a
 * new run.
 */
export class MsePlayer {
  private readonly video: HTMLMediaElement;
  private readonly opts: Options;
  private ms: MediaSource | null = null;
  private sbs: SourceBuffer[] = [];
  /** Init segments, fetched once and appended to every new MediaSource. */
  private initData: Promise<ArrayBuffer[]> | null = null;
  private objectUrl: string | null = null;
  /** Next segment to append in the current run, or null before the first append. */
  private next: number | null = null;
  /** Increases on every reset; async work of an older generation stops. */
  private generation = 0;
  private fetchCtl: AbortController | null = null;
  /** Serialises operations on the SourceBuffer. */
  private chain: Promise<void> = Promise.resolve();
  private loadingNext = false;
  private target: number | null = null;
  /** Play again once the target is loaded (a new MediaSource starts paused). */
  private resume = false;
  private pausedAt = -Infinity;
  private recovered = false;
  /** A full SourceBuffer already caused a reload since the last successful append. */
  private quotaReloaded = false;
  private destroyed = false;
  private failedSegment: number | null = null;
  /** Nothing but init segments was appended to this MediaSource. */
  private empty = true;
  /** An append failed between two pieces of a segment: only a fresh MediaSource can go on. */
  private halfAppended = false;

  constructor(video: HTMLMediaElement, opts: Options) {
    this.video = video;
    this.opts = opts;
    video.addEventListener("timeupdate", this.onTimeUpdate);
    video.addEventListener("waiting", this.onWaiting);
    video.addEventListener("error", this.onError);
    video.addEventListener("play", this.onPlay);
    this.open();
  }

  /** A seek is waiting for its segment; the video time is not meaningful until it lands. */
  get seeking() {
    return this.target !== null;
  }

  get kind() {
    return this.opts.source.kind;
  }

  private get segS() {
    return this.opts.source.segS;
  }

  private get count() {
    return this.opts.source.count;
  }

  private segmentOf(t: number) {
    return Math.min(Math.max(Math.floor(t / this.segS), 0), Math.max(this.count - 1, 0));
  }

  private fetchInit(urls: string[]) {
    this.initData ??= Promise.all(
      urls.map(async (u) => {
        const res = await fetch(u);
        if (!res.ok) throw new Error(`Preview init segment: ${(await res.text()) || res.statusText}`);
        return res.arrayBuffer();
      }),
    );
    // A failed fetch is retried by the next MediaSource.
    this.initData.catch(() => (this.initData = null));
    return this.initData;
  }

  private open() {
    const ms = new MediaSource();
    this.ms = ms;
    this.sbs = [];
    this.next = null;
    this.halfAppended = false;
    this.empty = true;
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = URL.createObjectURL(ms);
    this.video.src = this.objectUrl;
    const { source } = this.opts;
    this.chain = new Promise<void>((resolve) => {
      ms.addEventListener(
        "sourceopen",
        () => {
          try {
            ms.duration = this.count * this.segS;
            this.sbs = source.mimes.map((mime) => {
              const sb = ms.addSourceBuffer(mime);
              sb.mode = "segments";
              sb.timestampOffset = source.offset;
              return sb;
            });
          } catch (e) {
            this.sbs = [];
            this.opts.onStatus({ kind: "error", message: `Preview not supported: ${String(e)}` });
            resolve();
            return;
          }
          if (!source.init) {
            resolve();
            return;
          }
          const sbs = this.sbs;
          this.fetchInit(source.init)
            .then(async (data) => {
              for (const [i, sb] of sbs.entries()) {
                // Not the generation: the first seek bumps it without a new MediaSource.
                if (this.ms !== ms || this.destroyed) throw new Stale();
                await this.op(sb, () => sb.appendBuffer(data[i] as ArrayBuffer));
              }
            })
            .catch(this.ignoreStale)
            .finally(resolve);
        },
        { once: true },
      );
    });
  }

  destroy() {
    this.destroyed = true;
    this.generation++;
    this.fetchCtl?.abort();
    this.video.removeEventListener("timeupdate", this.onTimeUpdate);
    this.video.removeEventListener("waiting", this.onWaiting);
    this.video.removeEventListener("error", this.onError);
    this.video.removeEventListener("play", this.onPlay);
    this.video.removeAttribute("src");
    this.video.load();
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
  }

  /** True when `[t, t + 0.5]` (or up to the end) is buffered. */
  private isBuffered(t: number) {
    const b = this.video.buffered;
    for (let i = 0; i < b.length; i++) {
      if (b.start(i) <= t + 0.05 && b.end(i) >= Math.min(t + 0.5, this.count * this.segS - 0.1)) return true;
    }
    return false;
  }

  /**
   * Buffered ranges start where both audio and video have data, and Steam's audio starts a few ms
   * after the video. Setting `currentTime` just before a range made WebKitGTK land seconds off (by
   * the time played since the last seek), so such targets move into the range.
   */
  private snap(t: number) {
    const b = this.video.buffered;
    for (let i = 0; i < b.length; i++) {
      if (t < b.start(i) && b.start(i) - t < 0.25) return b.start(i) + 0.001;
    }
    return t;
  }

  /** How many seconds are buffered from `t` on, also behind a gap. */
  private bufferedAhead(t: number) {
    const b = this.video.buffered;
    let seconds = 0;
    for (let i = 0; i < b.length; i++) seconds += Math.max(0, b.end(i) - Math.max(b.start(i), t));
    return seconds;
  }

  /** True while the video plays, or is going to once the pending seek has landed. */
  get playing() {
    return this.resume || !this.video.paused;
  }

  /** Starts playback, or once the pending seek has landed. */
  play() {
    if (this.destroyed) return;
    this.pausedAt = -Infinity;
    if (this.seeking) this.resume = true;
    else void this.video.play().catch(() => {});
  }

  /** Pauses; it also holds over a seek that is still loading. */
  pause() {
    this.pausedAt = performance.now();
    this.resume = false;
    this.video.pause();
  }

  /** WebKitGTK starts playing again by itself when a pause falls into a short seek. */
  private onPlay = () => {
    if (performance.now() - this.pausedAt < PAUSE_HOLD_MS) this.video.pause();
  };

  /** Moves the video to `t`, loading the segment first when it is not buffered. */
  seek(t: number) {
    if (this.destroyed) return;
    this.target = t;
    this.failedSegment = null;
    if (this.kind === "transcode") void commands.previewPlayhead(this.opts.id, t);
    if (this.isBuffered(t) && !this.halfAppended) {
      this.video.currentTime = this.snap(t);
      this.target = null;
      this.opts.onStatus({ kind: "idle" });
      // Asked for while an earlier seek was still loading.
      if (this.resume) {
        this.resume = false;
        void this.video.play().catch(() => {});
      }
      this.topUp();
      return;
    }
    const s = this.segmentOf(t);
    this.opts.onStatus({ kind: "loading" });
    if (this.next !== null && s === this.next && this.loadingNext) {
      // The segment right after the buffer is already on its way.
      return;
    }
    if (this.next !== null && s === this.next && !this.halfAppended) {
      this.enqueueAppend(this.generation, s);
      return;
    }
    // Outside the run: start a new one in a fresh MediaSource. Removing all buffered data and
    // reusing the SourceBuffer made WebKitGTK land seconds past the target on the next seek.
    const gen = ++this.generation;
    this.fetchCtl?.abort();
    this.loadingNext = false;
    if (this.next !== null) {
      this.resume = this.resume || !this.video.paused;
      this.open();
    }
    this.next = s;
    this.enqueueAppend(gen, s);
  }

  private ignoreStale = (e: unknown) => {
    if (e instanceof Stale || (e instanceof DOMException && e.name === "AbortError")) return;
    this.opts.onStatus({ kind: "error", message: e instanceof Error ? e.message : String(e) });
  };

  private check(gen: number) {
    if (gen !== this.generation || this.destroyed) throw new Stale();
  }

  private waitIdle(sb: SourceBuffer) {
    if (!sb.updating) return Promise.resolve();
    return new Promise<void>((resolve) => sb.addEventListener("updateend", () => resolve(), { once: true }));
  }

  private async op(sb: SourceBuffer, run: () => void) {
    await this.waitIdle(sb);
    await new Promise<void>((resolve, reject) => {
      const done = () => {
        sb.removeEventListener("error", fail);
        resolve();
      };
      const fail = () => {
        sb.removeEventListener("updateend", done);
        reject(new Error("SourceBuffer error"));
      };
      sb.addEventListener("updateend", done, { once: true });
      sb.addEventListener("error", fail, { once: true });
      try {
        run();
      } catch (e) {
        sb.removeEventListener("updateend", done);
        sb.removeEventListener("error", fail);
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }

  private enqueueAppend(gen: number, s: number) {
    this.loadingNext = true;
    this.chain = this.chain
      .then(() => this.append(gen, s))
      .catch(this.ignoreStale)
      .finally(() => {
        if (gen !== this.generation) return;
        this.loadingNext = false;
        // A seek to just past the segment's last frame waits for the next one, and a paused video
        // has no `timeupdate` to ask for it. Only after an append, so a failed one is not repeated.
        if (this.video.seeking && this.next !== s && s === this.segmentOf(this.video.currentTime)) this.topUp();
      });
  }

  private async append(gen: number, s: number) {
    this.check(gen);
    // Only the next segment of the run: guards against a duplicate queued by `topUp`.
    if (s >= this.count || s !== this.next) return;
    const urls = this.opts.source.urls(s);
    const ctl = new AbortController();
    this.fetchCtl = ctl;
    const responses = urls && (await Promise.all(urls.map((u) => fetch(u, { signal: ctl.signal }))));
    this.check(gen);
    if (!responses || responses[0]?.status === 404) {
      // A segment with no chunks on disk: leave a gap and continue after it.
      this.next = s + 1;
      if (this.target !== null && this.segmentOf(this.target) === s) this.target = (s + 1) * this.segS + BEHIND_GAP_S;
      this.enqueueAppend(gen, s + 1);
      return;
    }
    // Index i belongs to SourceBuffer i; a missing audio chunk leaves only that buffer empty.
    const data: (ArrayBuffer | null)[] = [];
    for (const res of responses) {
      if (res.status === 404) {
        data.push(null);
        continue;
      }
      if (!res.ok) {
        const text = await res.text();
        if (res.status === 503) throw new Stale(); // cancelled because the playhead moved away
        this.failedSegment = s;
        throw new Error(`Preview segment ${s}: ${text || res.statusText}`);
      }
      data.push(await res.arrayBuffer());
    }
    this.check(gen);
    if (this.sbs.length === 0) throw new Error("Preview not available");
    // Setting `currentTime` flushes the pipeline. While the decoder is being set up, which the first
    // segment starts, WebKitGTK's main thread can lock up with it for good: the window stops
    // answering. So a new MediaSource is told where to go before it gets any footage.
    if (this.empty && this.target !== null && this.target >= AT_START_S) this.video.currentTime = this.target;
    this.empty = false;
    for (const [i, sb] of this.sbs.entries()) {
      const d = data[i];
      if (!d) continue;
      for (const [k, piece] of piecesOf(d).entries()) {
        try {
          await this.appendPiece(gen, sb, piece, s);
        } catch (e) {
          if (gen === this.generation && !(e instanceof Stale)) {
            this.failedSegment = s;
            this.halfAppended = k > 0;
          }
          throw e;
        }
        // A jump away has opened a fresh MediaSource by now; the rest of this segment is dropped.
        this.check(gen);
      }
    }
    this.next = s + 1;
    this.failedSegment = null;
    this.recovered = false;
    this.quotaReloaded = false;
    if (this.next >= this.count && this.ms?.readyState === "open") {
      await Promise.all(this.sbs.map((sb) => this.waitIdle(sb)));
      this.ms.endOfStream();
    }
    if (this.target !== null && this.segmentOf(this.target) === s) {
      const at = this.snap(this.target);
      // Not again to where the video stands, or was sent before the append: that would flush, see above.
      if (Math.abs(this.video.currentTime - at) > SAME_S && (this.video.currentTime !== 0 || at >= AT_START_S)) this.video.currentTime = at;
      this.target = null;
      this.opts.onStatus({ kind: "idle" });
      if (this.resume) {
        this.resume = false;
        void this.video.play().catch(() => {});
      }
    }
    // A gap that was not buffered yet when the video stalled ("waiting" fired before this append), or
    // that a seek went into: that one would never end.
    if (!this.video.paused || this.video.seeking) this.jumpGap();
    this.topUp();
  }

  /** Appends one piece of segment `s`, making room first when the SourceBuffer is full. */
  private async appendPiece(gen: number, sb: SourceBuffer, piece: Uint8Array<ArrayBuffer>, s: number) {
    try {
      await this.op(sb, () => sb.appendBuffer(piece));
    } catch (e) {
      if (!isQuota(e)) throw e;
      // Full: drop everything well behind where we are going and try once more. Right after a
      // far seek `currentTime` is still 0 in the fresh MediaSource, so the target counts.
      const cut = Math.min(this.target ?? this.video.currentTime, s * this.segS) - 5;
      if (cut > 0 && sb.buffered.length > 0 && sb.buffered.start(0) < cut) await this.op(sb, () => sb.remove(0, cut));
      this.check(gen);
      try {
        await this.op(sb, () => sb.appendBuffer(piece));
      } catch (e2) {
        // Still full: WebKitGTK had not freed the earlier MediaSources yet (many quick jumps,
        // e.g. while labelling). Start a fresh one at the same place, once.
        if (!isQuota(e2) || this.quotaReloaded) throw e2;
        console.warn("preview: SourceBuffer full; reloading");
        this.quotaReloaded = true;
        this.reload(this.target ?? s * this.segS);
        throw new Stale();
      }
    }
  }

  /** Appends the next segment when the buffer ahead runs low, and trims the buffer behind. */
  private topUp() {
    if (this.destroyed || this.next === null || this.loadingNext || this.target !== null) return;
    const t = this.video.currentTime;
    if (this.next < this.count && this.next !== this.failedSegment && this.bufferedAhead(t) < AHEAD_S) {
      this.enqueueAppend(this.generation, this.next);
    }
    const sbs = this.sbs;
    const b = this.video.buffered;
    if (sbs.length > 0 && b.length > 0 && t - b.start(0) > KEEP_BEHIND_S + this.segS) {
      const gen = this.generation;
      this.chain = this.chain
        .then(async () => {
          for (const sb of sbs) {
            this.check(gen);
            await this.op(sb, () => sb.remove(0, this.video.currentTime - KEEP_BEHIND_S));
          }
        })
        .catch(this.ignoreStale);
    }
  }

  private onTimeUpdate = () => {
    this.topUp();
  };

  /**
   * When the video is stuck in front of a gap (missing chunks, however many), moves it to the buffered
   * range after it. Segments are appended in one run, so a later range is always behind a gap.
   */
  private jumpGap() {
    const t = this.video.currentTime;
    if (this.target !== null || this.isBuffered(t)) return true;
    const b = this.video.buffered;
    for (let i = 0; i < b.length; i++) {
      if (b.start(i) > t) {
        this.video.currentTime = b.start(i) + 0.01;
        return true;
      }
    }
    return false;
  }

  private onWaiting = () => {
    if (!this.jumpGap()) this.topUp();
  };

  /**
   * A decode error kills the MediaSource; build a new one once and continue where we were.
   * WebKitGTK sometimes fails with "Failed to push buffer" when playback starts while the decoder
   * is still being set up (seen with H.264 and, more often, HEVC); the reload plays on.
   */
  private onError = () => {
    if (this.destroyed || !this.video.error) return;
    const message = this.video.error.message || `media error ${this.video.error.code}`;
    if (this.recovered) {
      this.opts.onStatus({ kind: "error", message });
      return;
    }
    console.warn(`preview: ${message}; reloading`);
    this.recovered = true;
    this.reload(this.target ?? this.video.currentTime);
  };

  /** A new MediaSource, continuing at `t` (and playing on if it was playing). */
  private reload(t: number) {
    // No "pause" event comes before an error, so this is still what the user wanted.
    this.resume = this.resume || !this.video.paused;
    this.generation++;
    this.fetchCtl?.abort();
    this.loadingNext = false;
    this.open();
    this.seek(t);
  }
}
