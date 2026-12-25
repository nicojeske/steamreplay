// PROTOTYPE, throwaway. Every backend call of the app goes through here (see the import in bindings.ts).
// Reads pass. Saves and reports to Fireshare get a made-up answer and stay in memory. Anything else is refused.
import { invoke as real } from "@tauri-apps/api/core";

const READS =
  /^(get_|list_|analyze_|check_|default_export_|preview_|fireshare_(options|check|review_states|review_queue|clip_context|speakers)$|cancel_job$|need_review_clips$|download_review_clip$|open_review_clip$|open_review_clip_proxy$)/;

let revision = 1;
const FAKES: Record<string, (args: Record<string, unknown>) => unknown> = {
  fireshare_save_correction: () => ({ correction: { id: "prototype", revision: ++revision, createdAt: null, savedBy: null, savedAt: null }, keptPersons: {} }),
  fireshare_set_speaker_person: () => ({ speaker: null, previousSavedBy: null }),
  fireshare_revert_correction: () => null,
  fireshare_set_reviewed: (a) => ({ state: a.reviewed ? "reviewed" : "awaiting_review", by: null, at: null, automatic: false, savedBy: null, savedAt: null }),
  fireshare_report_reviewing: () => [],
  fireshare_leave_reviewing: () => null,
};

export function invoke<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  if (cmd in FAKES) {
    console.info(`prototype: ${cmd} not sent`);
    return Promise.resolve(FAKES[cmd](args) as T);
  }
  if (READS.test(cmd)) return real<T>(cmd, args);
  console.info(`prototype: ${cmd} refused`);
  return Promise.reject({ kind: "refused", message: "The prototype only shows small words; this does nothing here." });
}
