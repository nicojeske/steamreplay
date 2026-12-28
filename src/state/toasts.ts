import { create } from "zustand";
import { errorDetails, errorMessage } from "../lib/ipc";

export type ToastKind = "error" | "success" | "info";
export type ToastAction = { label: string; run: () => void };
export type Toast = {
  id: number;
  kind: ToastKind;
  text: string;
  /** Of an error: what Copy adds to the text. */
  details?: string;
  actions?: ToastAction[];
  /** The failed job it is about. */
  jobId?: string;
};

/** How long a toast stays, unless hovered. */
export const TOAST_MS: Record<ToastKind, number> = { error: 8000, success: 6000, info: 5000 };

export const useToasts = create<{ toasts: Toast[] }>(() => ({ toasts: [] }));

let nextId = 0;

function push(kind: ToastKind, text: string, actions?: ToastAction[], of?: Pick<Toast, "details" | "jobId">) {
  const id = nextId++;
  useToasts.setState((s) => ({ toasts: [...s.toasts, { id, kind, text, actions, ...of }] }));
  return id;
}

export const toast = {
  error: (e: unknown, actions?: ToastAction[]) => {
    console.warn(e);
    return push("error", errorMessage(e), actions, { details: errorDetails(e) });
  },
  /** That job `jobId` failed. It goes once the job is no longer among the failed ones (state/jobs.ts). */
  jobFailed: (jobId: string, e: unknown, retry: () => void) => {
    console.warn(e);
    push("error", errorMessage(e), [{ label: "Retry", run: retry }], { details: errorDetails(e), jobId });
  },
  success: (text: string, actions?: ToastAction[]) => push("success", text, actions),
  /** Changes toast `id` in place and starts its time again; if it is gone by now, shows it as a new one. */
  replaceSuccess: (id: number, text: string, actions?: ToastAction[]) => {
    if (!useToasts.getState().toasts.some((t) => t.id === id)) return push("success", text, actions);
    useToasts.setState((s) => ({ toasts: s.toasts.map((t) => (t.id === id ? { ...t, kind: "success", text, actions } : t)) }));
    return id;
  },
  info: (text: string, actions?: ToastAction[]) => push("info", text, actions),
  /** A hint that two steps in a row can each have reason to give: not said a second time while it stands. */
  infoOnce: (text: string) => useToasts.getState().toasts.find((t) => t.kind === "info" && t.text === text)?.id ?? push("info", text),
  dismiss: (id: number) => useToasts.setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  /** Calls `then` once toast `id` is gone: its time is up, it was closed, or one of its actions was pressed (which runs first). */
  whenGone: (id: number, then: () => void) => {
    const stop = useToasts.subscribe(({ toasts }) => {
      if (toasts.some((t) => t.id === id)) return;
      stop();
      then();
    });
  },
};
