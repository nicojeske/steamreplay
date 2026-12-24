// What a panel shows instead of its content: it is on its way, or it could not be read.

import type { MouseEvent } from "react";
import { RotateCcw, TriangleAlert } from "lucide-react";
import { CopyError } from "../CopyError";
import { Button } from "./Button";
import { EmptyState, Spinner } from "./misc";

/** Fills a panel while its content is on its way. It shows after a moment, so that what comes quickly doesn't flicker. */
export function Loading() {
  return (
    <div className="center-fill late" aria-busy>
      <Spinner size={20} />
      <span className="sr-only">Loading…</span>
    </div>
  );
}

type FailedProps = {
  /** What it is about, as a sentence: "Highlights could not be read". */
  title: string;
  /** Why. */
  message: string;
  onRetry: () => void;
  /** What Copy adds to `message`; without any there is no Copy. */
  details?: string;
  className?: string;
};

/** Fills a panel whose content could not be read. */
export function LoadFailed({ title, message, details, onRetry, className }: FailedProps) {
  return (
    <EmptyState icon={<TriangleAlert size={22} />} title={title} className={className}>
      <p className="muted break-words">
        {message} <CopyError message={message} details={details} />
      </p>
      <Button size="sm" icon={<RotateCcw size={14} />} onClick={onRetry}>
        Retry
      </Button>
    </EmptyState>
  );
}

/** The same as a line, for a part of a panel. `onRetry` gets the click, for a line in a place that takes clicks itself. */
export function LoadFailedLine({ title, message, onRetry, className }: Omit<FailedProps, "onRetry" | "details"> & { onRetry: (e: MouseEvent) => void }) {
  return (
    <div className={`load-failed-line ${className ?? ""}`}>
      <TriangleAlert size={14} className="warn" aria-hidden />
      <span className="break-words" title={message}>
        {title}: {message}
      </span>
      <Button size="sm" variant="ghost" icon={<RotateCcw size={13} />} onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}
