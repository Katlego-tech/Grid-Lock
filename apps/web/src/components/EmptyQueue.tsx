import { formatClock } from "../queue";

/** The queue after a successful poll with nothing open (frame C). */
export function EmptyQueue({ lastSuccessAt }: { lastSuccessAt: Date }) {
  return (
    <div className="rounded-gl border-2 border-dashed border-rule bg-surface/55 px-12 py-11">
      <h2 className="font-display text-2xl font-bold tracking-[.02em]">No open reports</h2>
      <p className="mt-2 max-w-[56ch] text-[17px] leading-[1.45]">
        New reports appear here, ranked by tier, within 5 seconds of being sent. Reports you
        acknowledge leave this list.
      </p>
      <p className="mt-[18px] text-sm text-ink-muted">
        Last checked{" "}
        <time dateTime={lastSuccessAt.toISOString()} className="font-mono">
          {formatClock(lastSuccessAt, { seconds: true })}
        </time>
      </p>
    </div>
  );
}
