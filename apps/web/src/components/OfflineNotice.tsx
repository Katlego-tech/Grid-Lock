import { formatClock } from "../queue";

/** Shown above the snapshot while Offline (docs/design/responder-console.md section 6.3). */
export function OfflineNotice({ lastSuccessAt }: { lastSuccessAt: Date | null }) {
  return (
    <p className="notice" role="status">
      <strong>Can&apos;t reach GridLock.</strong>{" "}
      {lastSuccessAt === null ? (
        <span>No reports have loaded yet. Retrying every 2 seconds.</span>
      ) : (
        <span>
          This list is from <time>{formatClock(lastSuccessAt, { seconds: true })}</time> and may be
          out of date. Reports sent since then are not shown. Retrying every 2 seconds.
        </span>
      )}
    </p>
  );
}
