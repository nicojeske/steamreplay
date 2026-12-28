// The volumes of the open Recording's Tracks, for its preview and for what is exported of it.

import { create } from "zustand";
import { commands, type SessionDetail, type TrackVolumes } from "../bindings";
import { failedTo } from "../lib/failure";
import { unwrap } from "../lib/ipc";
import { FULL_VOLUMES, isMix, type TrackKey } from "../lib/tracks";
import { toast } from "./toasts";

type TrackVolumesState = {
  /** The open Recording, if it has separate Tracks. */
  recording: string | null;
  volumes: TrackVolumes;
  /** What a Recording opens with. */
  defaults: TrackVolumes;
  /** Whether the preview plays the Tracks once they are at full volume too: their sliders were opened. */
  wanted: boolean;
  /** The preview could not play the Tracks, so the Mix is heard. */
  failed: boolean;
};

export const useTrackVolumes = create<TrackVolumesState>(() => ({
  recording: null,
  volumes: FULL_VOLUMES,
  defaults: FULL_VOLUMES,
  wanted: false,
  failed: false,
}));

/** The volumes a Recording that opens gets; `null` without separate Tracks. */
export async function readDefaults(detail: SessionDetail): Promise<TrackVolumes | null> {
  if (!detail.separateTracks) return null;
  try {
    return await unwrap(commands.getTrackVolumes());
  } catch (e) {
    console.warn("could not read the default Track volumes", e);
    return FULL_VOLUMES;
  }
}

/** Recording `id` opens with `defaults`, or has no Tracks (`null`). What was set for the one before is forgotten. */
export function openTracks(id: string, defaults: TrackVolumes | null) {
  const volumes = defaults ?? FULL_VOLUMES;
  useTrackVolumes.setState({ recording: defaults && id, volumes, defaults: volumes, wanted: false, failed: false });
}

export const setTrackVolume = (track: TrackKey, percent: number) =>
  useTrackVolumes.setState((s) => ({ volumes: { ...s.volumes, [track]: percent } }));

/** Makes the volumes of the open Recording those that the next one opens with. */
export async function saveAsDefault() {
  const { volumes } = useTrackVolumes.getState();
  try {
    await unwrap(commands.setTrackVolumes(volumes));
    useTrackVolumes.setState({ defaults: volumes });
  } catch (e) {
    toast.error(failedTo("save the Track volumes", e));
  }
}

/** The volumes that a clip of `recording` asked for now gets; `null` for the Mix. */
export function tracksFor(recording: string): TrackVolumes | null {
  const s = useTrackVolumes.getState();
  return s.recording === recording && !isMix(s.volumes) ? s.volumes : null;
}
