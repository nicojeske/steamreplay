import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { commands } from "../bindings";
import { closeClipEditor } from "../state/clipEditor";
import { selectBusy, useExports } from "../state/exports";

export type { Update };

/** The NSIS install and the AppImage can update themselves; `.deb` and `tauri dev` cannot. */
export const updaterSupported = (): Promise<boolean> => commands.updaterSupported();

/** The newer release, or null when up to date or when this build cannot update. Throws when offline. */
export async function checkForUpdate(): Promise<Update | null> {
  if (!(await updaterSupported())) return null;
  return check();
}

/** Resolves once no export is queued or running. */
export function waitForExports(): Promise<void> {
  if (!selectBusy(useExports.getState())) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = useExports.subscribe((s) => {
      if (selectBusy(s)) return;
      unsubscribe();
      resolve();
    });
  });
}

/** Updates whose download is there, so that asking again after a "Keep editing" doesn't repeat it. */
const downloaded = new WeakSet<Update>();

/**
 * Downloads and installs `update`, then restarts the app. False if the person stays in the clip editor
 * with an unsaved edit: nothing is installed then. `onProgress` gets 0–1, or null when the size is unknown.
 * `onWaiting` says that exports started meanwhile are waited for.
 */
export async function installUpdate(
  update: Update,
  onProgress: (fraction: number | null) => void,
  onWaiting: () => void = () => {},
): Promise<boolean> {
  if (!downloaded.has(update)) {
    let total = 0;
    let received = 0;
    await update.download((e) => {
      if (e.event === "Started") {
        total = e.data.contentLength ?? 0;
        onProgress(total > 0 ? 0 : null);
      } else if (e.event === "Progress") {
        received += e.data.chunkLength;
        onProgress(total > 0 ? Math.min(1, received / total) : null);
      }
    });
    downloaded.add(update);
  }
  // Only now, as edits and exports go on during the download; the editor is closed, so that none is
  // made during the install. Exports can also start while closing waits for the last save.
  do {
    if (selectBusy(useExports.getState())) onWaiting();
    await waitForExports();
    if (!(await closeClipEditor())) return false;
  } while (selectBusy(useExports.getState()));
  downloaded.delete(update); // The install uses it up, even if it fails.
  await update.install();
  // On Windows the passive installer has already closed the app; this covers the AppImage.
  await relaunch();
  return true;
}
