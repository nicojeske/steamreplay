import { openUrl } from "@tauri-apps/plugin-opener";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { failedBySystem } from "../lib/failure";
import { toast } from "./toasts";

/** Opens `url` in the system's browser. */
export async function openLink(url: string) {
  try {
    await openUrl(url);
  } catch (e) {
    toast.error(failedBySystem("open the link in the browser", e));
  }
}

export async function copyLink(url: string) {
  try {
    await writeText(url);
    toast.info("Link copied");
  } catch (e) {
    toast.error(failedBySystem("copy the link", e));
  }
}
