import { formatAge, formatClock } from "../queue";

export interface AgeProps {
  now: Date;
  receivedAt: string;
  /** Desk cards add the clock time of `receivedAt`; review items do not. */
  clock?: boolean;
}

/** `{age}` of a `received_at`, then (optionally) its `HH:MM`. */
export function Age({ now, receivedAt, clock }: AgeProps) {
  const received = new Date(receivedAt);
  return (
    <span className="text-ink">
      {formatAge(now.getTime() - received.getTime())}
      {clock === true ? (
        <time dateTime={receivedAt} className="ml-1.5 font-mono text-[13px] text-ink-muted">
          {formatClock(received)}
        </time>
      ) : null}
    </span>
  );
}
