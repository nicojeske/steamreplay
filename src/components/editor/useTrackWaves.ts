import { useEffect, useRef, useState } from "react";
import { Channel } from "@tauri-apps/api/core";
import { commands, type SessionDetail, type WaveformMeta } from "../../bindings";
import { IpcError, errorMessage, unwrap } from "../../lib/ipc";
import type { TrackKey } from "../../lib/tracks";
import type { TrackWave, TrackWaves } from "../../lib/trackLanes";
import { recordingTiles } from "../../lib/waveform";

/** The people first: they are what the lanes are for. */
const READ_ORDER: readonly TrackKey[] = ["mic", "voice", "game", "other"];

const READING: TrackWave = { kind: "reading" };

/**
 * The waveforms of the open Recording's Tracks, `null` if it has none. They are read one after the other once
 * `mix`, the Mix's layout, is there, and again for each new one: it was analysed anew then, for more footage or
 * for a cleared cache. What was read before stays until its new one is there. One that can't be read has a retry of
 * its own, and the others go on.
 */
export function useTrackWaves(detail: SessionDetail, mix: WaveformMeta | null): TrackWaves | null {
  const id = detail.summary.id;
  const { separateTracks } = detail;
  const [waves, setWaves] = useState<TrackWaves>({ game: READING, mic: READING, voice: READING, other: READING });
  /** Reads one Track again. A lane can still have the retry of an earlier round. */
  const retry = useRef<(track: TrackKey) => void>(() => undefined);

  useEffect(() => {
    if (!separateTracks) return;
    let active = true;
    /** The jobs of the Tracks being read now. */
    const jobs = new Map<TrackKey, string>();
    const started = new Set<TrackKey>();
    const set = (track: TrackKey, wave: TrackWave) => active && setWaves((all) => ({ ...all, [track]: wave }));
    const read = async (track: TrackKey, reading?: TrackWave) => {
      const jobId = crypto.randomUUID();
      started.add(track);
      jobs.set(track, jobId);
      try {
        const meta = await unwrap(commands.analyzeAudio(id, track, jobId, new Channel()));
        set(track, { kind: "ready", tiles: recordingTiles(id, meta, track) });
      } catch (e) {
        if (e instanceof IpcError && e.kind === "cancelled") {
          // A stopped retry is read by no one now: it waits like the others. Unless it is read anew already.
          if (reading) setWaves((all) => (all[track] === reading ? { ...all, [track]: READING } : all));
          return;
        }
        set(track, { kind: "failed", message: errorMessage(e), retry: () => retry.current(track) });
      } finally {
        jobs.delete(track);
      }
    };
    retry.current = (track) => {
      const reading: TrackWave = { kind: "reading", retried: true };
      set(track, reading);
      if (!jobs.has(track)) void read(track, reading);
    };
    void (async () => {
      if (!mix) return;
      for (const track of READ_ORDER) {
        // A retry may have been faster.
        if (!started.has(track)) await read(track);
        if (!active) return;
      }
    })();
    return () => {
      active = false;
      jobs.forEach((jobId) => void commands.cancelJob(jobId));
    };
  }, [id, separateTracks, mix]);

  return separateTracks ? waves : null;
}
