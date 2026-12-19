import { Channel } from "@tauri-apps/api/core";
import type { AppError, JobEvent, JobEvent_Deserialize, JobPhase } from "../bindings";
import { IpcError, errorMessage, unwrap, type Result } from "./ipc";

/** A `running` event: the phase a clip job is in and how far through it. */
export type JobRunning = Extract<JobEvent, { kind: "running" }>;

/** How a clip job ended: done, failed or cancelled. */
export type JobEnd = Exclude<JobEvent, { kind: "running" }>;

/**
 * Runs a clip job (a Highlight publish or an export-queue job): `start` invokes its command with
 * the channel its events come down. Each `running` event goes to `onRunning` until the job ends;
 * one that arrives after the end is dropped. Resolves with the end event. A command that could
 * not be run at all counts as failed in `phase`, the job's first step.
 */
export async function runJob(
  start: (events: Channel<JobEvent_Deserialize>) => Promise<Result<JobEvent>>,
  phase: JobPhase,
  onRunning: (e: JobRunning) => void,
): Promise<JobEnd> {
  let ended = false;
  const events = new Channel<JobEvent_Deserialize>();
  events.onmessage = (e) => {
    if (!ended && e.kind === "running") onRunning(e);
  };
  let end: JobEvent;
  try {
    end = await unwrap(start(events));
  } catch (e) {
    end = { kind: "failed", phase, error: appError(e), path: null };
  }
  ended = true;
  // The command returns only end events; a stray `running` one ends nothing.
  return end.kind === "running" ? { kind: "failed", phase: end.phase, error: { kind: "io", message: "the job ended without an end event" }, path: null } : end;
}

function appError(e: unknown): AppError {
  return e instanceof IpcError ? { kind: e.kind, message: e.message } : { kind: "io", message: errorMessage(e) };
}

/** The error of a failed job, for toasts and messages (`kind: message`, as other command errors read). */
export const jobError = (end: Extract<JobEnd, { kind: "failed" }>) => new IpcError(end.error);
