import type { AppError, ChangedBy } from "../bindings";

export type Result<T> = { status: "ok"; data: T } | { status: "error"; error: AppError };

/** An error to show: its message is a sentence for the person, and Copy adds the technical `details`. */
export class Failure extends Error {
  readonly details: string | undefined;
  constructor(message: string, details?: string | null) {
    super(message);
    this.details = details ?? undefined;
  }
}

export class IpcError extends Failure {
  readonly kind: AppError["kind"];
  /** Who changed the clip, with the `correctionOutdated` kind. */
  readonly changedBy: ChangedBy | undefined;
  constructor(err: AppError) {
    super(err.message, err.details);
    this.kind = err.kind;
    this.changedBy = err.changedBy ?? undefined;
  }
}

/** Unwraps a tauri-specta result, throwing `IpcError` on `{ status: "error" }`. */
export async function unwrap<T>(result: Promise<Result<T>>): Promise<T> {
  const r = await result;
  if (r.status === "error") throw new IpcError(r.error);
  return r.data;
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

/** What Copy adds to `errorMessage`. */
export const errorDetails = (e: unknown): string | undefined => (e instanceof Failure ? e.details : undefined);

/** No answer came from Fireshare, or it failed itself: the same call may work later, unlike a refused one. */
export const mayWorkLater = (e: unknown): e is IpcError & { kind: "unreachable" | "serverError" } =>
  e instanceof IpcError && (e.kind === "unreachable" || e.kind === "serverError");
