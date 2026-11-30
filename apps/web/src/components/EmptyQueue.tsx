import { cn } from "../lib/cn";
import { formatClock } from "../queue";

/** The queue after a successful poll with nothing open (frames C and F). */
export function EmptyQueue({ lastSuccessAt, desk }: { lastSuccessAt: Date; desk: boolean }) {
  return (
    <div
      className={cn(
        "rounded-gl border-2 border-dashed border-rule bg-surface/55",
        desk ? "px-12 py-11" : "m-s3 px-5 py-[26px]",
      )}
    >
      <h2
        className={cn("font-display font-bold tracking-[.02em]", desk ? "text-2xl" : "text-[28px]")}
      >
        No open reports
      </h2>
      <p className={cn("mt-2 max-w-[56ch] leading-[1.45]", desk ? "text-[17px]" : "text-md")}>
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
