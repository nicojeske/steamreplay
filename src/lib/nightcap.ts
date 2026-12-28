import type { DiscoveryInfo, RootCheck, TracksNote } from "../bindings";

/** The account id of recordings from Nightcap (`steam::nightcap::ACCOUNT_ID` in core); Steam's are numbers. */
export const NIGHTCAP = "nightcap";

/** Every folder the app looked in for recordings: Steam's usual places and the one Nightcap says it uses. */
export const checkedFolders = (info: DiscoveryInfo): RootCheck[] => (info.nightcap ? [...info.checkedRoots, info.nightcap] : info.checkedRoots);

/** Under the player of a Recording of Nightcap's that plays with the Mix alone. */
export const TRACKS_NOTE: Record<TracksNote, string> = {
  otherFormat: "From another version of Nightcap: update SteamReplay for its Tracks.",
  noInfo: "nightcap.json is missing or unreadable, so its Tracks can't be used.",
  incomplete: "Some of its Tracks are missing, so they can't be used.",
};
