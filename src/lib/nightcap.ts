import type { DiscoveryInfo, RootCheck } from "../bindings";

/** The account id of recordings from Nightcap (`steam::nightcap::ACCOUNT_ID` in core); Steam's are numbers. */
export const NIGHTCAP = "nightcap";

/** Every folder the app looked in for recordings: Steam's usual places and the one Nightcap says it uses. */
export const checkedFolders = (info: DiscoveryInfo): RootCheck[] => (info.nightcap ? [...info.checkedRoots, info.nightcap] : info.checkedRoots);
