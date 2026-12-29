import { useEffect, useRef, useState, type RefObject } from "react";
import { RotateCcw, VideoOff } from "lucide-react";
import { commands, type PreviewInfo } from "../../bindings";
import { errorMessage, Failure, unwrap } from "../../lib/ipc";
import { canPlayOriginal, MsePlayer, originalSource, transcodeSource, type PlayerStatus } from "../../lib/msePlayer";
import { useShortcut } from "../../lib/shortcuts";
import { isMix } from "../../lib/tracks";
import { TrackSound } from "../../lib/trackSound";
import { toast } from "../../state/toasts";
import { useTrackVolumes } from "../../state/trackVolumes";
import { followVolume } from "../../state/volume";
import { selectionSegments, startPass } from "../../state/cutting";
import { followPlayhead, useView } from "../../state/view";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/misc";
import { Transport } from "./Transport";
import { videoAreaRef } from "../../state/videoArea";

type Props = {
  id: string;
  /** The preview opened (for the Info tab). */
  onInfo: (info: PreviewInfo | null) => void;
  /**
   * Set when this player goes while it plays. `Editor`'s next one for the recording then goes on playing: it makes
   * another one when footage was added or deleted. Whatever takes the `Editor` itself away takes this with it.
   */
  playingOn: RefObject<boolean>;
};

/** Playhead updates from the video, at most this often. */
const SYNC_INTERVAL_MS = 1000 / 30;
const RATES = [1, 2, 4];
/** A seek that ends this far from where it was to go went into missing footage and on behind it (s). */
const MOVED_ON_S = 0.5;

type Load = { kind: "opening" } | { kind: "ready"; info: PreviewInfo } | { kind: "failed"; message: string };

/** Sessions whose original video failed to play; they use the transcoded preview until restart. */
const fellBack = new Set<string>();

/** The preview video, synced with the playhead, with the transport bar below it. */
export function Player({ id, onInfo, playingOn }: Props) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const playerRef = useRef<MsePlayer | null>(null);
  const trackSoundRef = useRef<TrackSound | null>(null);
  const [load, setLoad] = useState<Load>({ kind: "opening" });
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<PlayerStatus>({ kind: "idle" });
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  /** J: simulated reverse playback (MSE has no negative rates). 0 = off. */
  const [reverse, setReverse] = useState(0);
  const onInfoRef = useRef(onInfo);
  useEffect(() => {
    onInfoRef.current = onInfo;
  });

  // Before the effect below, so that its cleanup still finds the player. Not on a Retry, which is the same player.
  useEffect(
    () => () => {
      if (playerRef.current?.playing) playingOn.current = true;
    },
    [playingOn],
  );

  // Open the preview and create the player: the original video when the webview can decode it,
  // else (or after it failed to play) the transcoded preview.
  useEffect(() => {
    let active = true;
    // Play asked for while there is no player (a suggestion clicked as the preview opens) is for the next one.
    let playedSeq = useView.getState().playSeq;
    const start = (info: PreviewInfo, original: boolean) => {
      const video = videoRef.current;
      if (!active || !video) return;
      const source = original && info.direct ? originalSource(id, info.direct) : transcodeSource(id, info);
      const player = new MsePlayer(video, {
        id,
        source,
        onStatus: (s) => {
          if (!active) return;
          if (s.kind === "error" && player.kind === "original" && info.mode === "auto") {
            console.warn(`preview: original video failed (${s.message}); using the transcoded preview`);
            void fallBack();
            return;
          }
          setStatus(s);
        },
      });
      playerRef.current = player;
      player.seek(useView.getState().playheadS);
      if (useView.getState().playSeq !== playedSeq || playingOn.current) player.play();
      playingOn.current = false;
      setLoad({ kind: "ready", info });
      onInfoRef.current(info);
    };
    const fallBack = async () => {
      fellBack.add(id);
      playerRef.current?.destroy();
      playerRef.current = null;
      // The failed player had those so far.
      playedSeq = useView.getState().playSeq;
      setStatus({ kind: "loading" });
      try {
        const info = await unwrap(commands.previewFallback(id, useView.getState().playheadS));
        setStatus({ kind: "idle" });
        start(info, false);
      } catch (e) {
        if (active) setLoad({ kind: "failed", message: errorMessage(e) });
      }
    };
    unwrap(commands.getPreviewInfo(id))
      .then((info) => {
        const d = info.direct;
        const original = d !== null && (info.mode === "original" || (!fellBack.has(id) && canPlayOriginal(d)));
        if (original || info.backend !== null) start(info, original);
        else void fallBack();
      })
      .catch((e: unknown) => active && setLoad({ kind: "failed", message: errorMessage(e) }));
    return () => {
      active = false;
      playerRef.current?.destroy();
      playerRef.current = null;
      useView.getState().setPlaying(false);
      onInfoRef.current(null);
      void commands.previewClose(id);
    };
  }, [id, attempt, playingOn]);

  // Volume and mute from the transport. Properties of the element, so they survive a new MsePlayer.
  useEffect(() => followVolume(() => videoRef.current), []);

  // The Tracks beside the video, instead of its own sound: once one was turned down, or their sliders were opened.
  const tracks = load.kind === "ready" ? load.info.tracks : null;
  const playTracks = useTrackVolumes((s) => !s.failed && (s.wanted || !isMix(s.volumes)));
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !tracks || !playTracks) return;
    const sound = new TrackSound(video, {
      id,
      chunks: tracks,
      volumes: useTrackVolumes.getState().volumes,
      at: playerRef.current?.seeking ? useView.getState().playheadS : video.currentTime,
      main: {
        get seeking() {
          return playerRef.current?.seeking ?? true;
        },
        seek: (t) => playerRef.current?.seek(t),
        play: () => playerRef.current?.play(),
        pause: () => playerRef.current?.pause(),
      },
      onFailed: (message) => {
        useTrackVolumes.setState({ failed: true });
        toast.error(new Failure("The Tracks can't be played here, so you hear the Mix.", message));
      },
    });
    trackSoundRef.current = sound;
    const stop = useTrackVolumes.subscribe((s, prev) => s.volumes !== prev.volumes && sound.setVolumes(s.volumes));
    return () => {
      stop();
      sound.destroy();
      trackSoundRef.current = null;
    };
  }, [id, tracks, playTracks]);

  // A seek into missing footage goes on behind it: so does the playhead. While playing it follows anyway.
  useEffect(() => {
    const video = videoRef.current;
    const landed = () => {
      if (!video?.paused || playerRef.current?.seeking) return;
      if (Math.abs(video.currentTime - useView.getState().playheadS) > MOVED_ON_S) useView.getState().setPlayhead(video.currentTime);
    };
    video?.addEventListener("seeked", landed);
    return () => video?.removeEventListener("seeked", landed);
  }, []);

  // Seeks from the timeline, the moments list and keys.
  useEffect(
    () =>
      useView.subscribe((s, prev) => {
        if (s.seekSeq !== prev.seekSeq) {
          playerRef.current?.seek(s.seekTarget);
          trackSoundRef.current?.seek(s.seekTarget);
        }
        if (s.playSeq !== prev.playSeq) {
          setReverse(0);
          playerRef.current?.play();
        }
      }),
    [],
  );

  // While playing (per animation frame): video time → playhead (throttled), follow mode, and the backend's prefetch.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !playing) return;
    let handle = 0;
    let lastSync = 0;
    let lastSegment = -1;
    let lastT = video.currentTime;
    const segS = load.kind === "ready" ? load.info.segmentS : 12;
    const tick = (now: number) => {
      if (now - lastSync >= SYNC_INTERVAL_MS) {
        lastSync = now;
        // While a seek loads, the video still shows (or after a reset: is empty at 0 s) the old
        // position; writing that back would undo the click.
        if (playerRef.current?.seeking) {
          schedule();
          return;
        }
        const t = video.currentTime;
        const prevT = lastT;
        lastT = t;
        // A segmented suggestion plays its segments back to back.
        if (useView.getState().skipGap(prevT, t)) {
          lastT = useView.getState().seekTarget;
          schedule();
          return;
        }
        // Loop selection: wrap when playback runs over its end (not when a seek jumps past it).
        const endS = useView.getState().loop ? selectionSegments()?.slice(-1)[0].endS : undefined;
        if (endS !== undefined && prevT < endS && t >= endS && t - prevT < 1) {
          lastT = startPass() ?? t;
          schedule();
          return;
        }
        useView.getState().setPlayhead(t);
        followPlayhead();
        const seg = Math.floor(t / segS);
        if (seg !== lastSegment) {
          lastSegment = seg;
          void commands.previewPlayhead(id, t);
        }
      }
      schedule();
    };
    // requestAnimationFrame, not requestVideoFrameCallback: WebKitGTK has the latter but never
    // calls it back for MSE video, so the playhead only moved on pause.
    const schedule = () => {
      handle = requestAnimationFrame(tick);
    };
    schedule();
    return () => {
      cancelAnimationFrame(handle);
      // Not from a player that is gone: its video is empty at 0 s then, and the playhead is where the next one starts.
      if (playerRef.current && !playerRef.current.seeking) useView.getState().setPlayhead(video.currentTime);
    };
  }, [playing, id, load]);

  // Simulated reverse playback.
  useEffect(() => {
    if (reverse === 0) return;
    const step = 0.1;
    const timer = window.setInterval(() => {
      const video = videoRef.current;
      if (!video) return;
      const t = Math.max(0, video.currentTime - step * reverse);
      useView.getState().seek(t);
      followPlayhead();
      if (t === 0) setReverse(0);
    }, step * 1000);
    return () => window.clearInterval(timer);
  }, [reverse]);

  const ready = load.kind === "ready";
  const fps = ready ? load.info.fps : 60;

  // Play at the end starts from the beginning, the Tracks with it. Left to the element, it goes to 0, which is not
  // loaded any more, and on from where the buffer starts, while the Tracks play from 0.
  const play = () => {
    if (videoRef.current?.ended) useView.getState().seek(0);
    playerRef.current?.play();
  };
  // Through the player, which also knows of a seek that is still loading.
  const togglePlay = () => {
    const player = playerRef.current;
    if (!player) return;
    setReverse(0);
    if (player.playing) player.pause();
    else play();
  };
  const pause = () => {
    setReverse(0);
    playerRef.current?.pause();
  };
  const playForward = () => {
    const video = videoRef.current;
    const player = playerRef.current;
    if (!video || !player) return;
    setReverse(0);
    if (!player.playing) {
      video.playbackRate = 1;
      play();
    } else {
      video.playbackRate = RATES[(RATES.indexOf(video.playbackRate) + 1) % RATES.length] ?? 1;
    }
  };
  const playBackward = () => {
    playerRef.current?.pause();
    setReverse((r) => (r === 0 ? 2 : Math.min(r * 2, 8)));
  };
  const jump = (dt: number) => {
    const video = videoRef.current;
    if (video) useView.getState().seek(video.currentTime + dt);
  };
  const frame = (dir: 1 | -1) => {
    playerRef.current?.pause();
    jump(dir / fps);
  };

  useShortcut("playPause", togglePlay, ready);
  useShortcut("pause", pause, ready);
  useShortcut("playForward", playForward, ready);
  useShortcut("playBackward", playBackward, ready);
  useShortcut("back1", () => jump(-1), ready);
  useShortcut("forward1", () => jump(1), ready);
  useShortcut("back5", () => jump(-5), ready);
  useShortcut("forward5", () => jump(5), ready);
  useShortcut("prevFrame", () => frame(-1), ready);
  useShortcut("nextFrame", () => frame(1), ready);

  return (
    <div className="player">
      <div className="video-frame" ref={videoAreaRef}>
        <video
          ref={videoRef}
          playsInline
          onPlay={() => {
            setPlaying(true);
            useView.getState().setPlaying(true);
          }}
          onPause={() => {
            setPlaying(false);
            useView.getState().setPlaying(false);
          }}
          onRateChange={(e) => setRate(e.currentTarget.playbackRate)}
          onClick={togglePlay}
        />
        {load.kind === "opening" && (
          <div className="video-overlay late">
            <Spinner size={22} />
            <span>Preparing preview…</span>
          </div>
        )}
        {ready && status.kind === "loading" && (
          <div className="video-overlay subtle late">
            <Spinner size={22} />
          </div>
        )}
        {(load.kind === "failed" || status.kind === "error") && (
          <div className="video-overlay error">
            <VideoOff size={26} aria-hidden />
            <span>{load.kind === "failed" ? `Preview unavailable: ${load.message}` : status.kind === "error" && status.message}</span>
            <Button
              size="sm"
              icon={<RotateCcw size={14} />}
              onClick={() => {
                setLoad({ kind: "opening" });
                setStatus({ kind: "idle" });
                setAttempt((a) => a + 1);
              }}
            >
              Retry
            </Button>
          </div>
        )}
      </div>
      <Transport
        ready={ready}
        playing={playing}
        rateLabel={reverse > 0 ? `−${reverse}×` : `${rate}×`}
        onTogglePlay={togglePlay}
        onJump={jump}
        onFrame={frame}
        onRate={playForward}
      />
    </div>
  );
}
