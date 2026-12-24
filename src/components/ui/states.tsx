// What a panel shows instead of its content: it is on its way, or it could not be read.

import { RotateCcw, TriangleAlert } from "lucide-react";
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
  className?: string;
};

/** Fills a panel whose content could not be read. */
export function LoadFailed({ title, message, onRetry, className }: FailedProps) {
  return (
    <EmptyState icon={<TriangleAlert size={22} />} title={title} className={className}>
      <p className="muted break-words">{message}</p>
      <Button size="sm" icon={<RotateCcw size={14} />} onClick={onRetry}>
        Retry
      </Button>
    </EmptyState>
  );
}

/** The same as a line, for a part of a panel. */
export function LoadFailedLine({ title, message, onRetry }: FailedProps) {
  return (
    <div className="load-failed-line">
      <TriangleAlert size={14} className="warn" aria-hidden />
      <span className="break-words">
        {title}: {message}
      </span>
      <Button size="sm" variant="ghost" icon={<RotateCcw size={13} />} onClick={onRetry}>
        Retry
      </Button>
    </div>
  );
}
