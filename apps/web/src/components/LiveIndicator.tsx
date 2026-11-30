import type { Connection } from "../usePolledQueue";
import { cn } from "../lib/cn";
import { formatAge, formatClock } from "../queue";

export interface LiveIndicatorProps {
  connection: Connection;
  lastSuccessAt: Date | null;
  now: Date;
  /** The 375 px bar: the state word and the clock only. */
  compact?: boolean;
}

/** The bar's freshness readout (docs/design/responder-console.md section 5 and 6.3). */
export function LiveIndicator({ connection, lastSuccessAt, now, compact }: LiveIndicatorProps) {
  const clock = <time dateTime={now.toISOString()}>{formatClock(now)}</time>;

  if (connection === "connecting") {
    return <div className={cn("live", compact === true && "compact")}>{clock}</div>;
  }

  const elapsed =
    lastSuccessAt === null ? null : formatAge(now.getTime() - lastSuccessAt.getTime());

  if (connection === "offline") {
    return (
      <div className={cn("live offline", compact === true && "compact")}>
        <span className="dot" aria-hidden="true" />
        <b>Offline</b>
        {compact !== true && elapsed !== null ? ` · last updated ${elapsed} ago` : null} {clock}
      </div>
    );
  }

  // Stale looks exactly like Live: the growing age is the signal.
  return (
    <div className={cn("live", compact === true && "compact")}>
      <span className="dot" aria-hidden="true" />
      {compact === true || elapsed === null ? "Live" : `Live · updated ${elapsed} ago`} {clock}
    </div>
  );
}
