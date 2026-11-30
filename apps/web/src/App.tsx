import { LiveIndicator } from "./components/LiveIndicator";
import { OfflineNotice } from "./components/OfflineNotice";
import { Mark } from "./Mark";
import { useNow, usePolledQueue } from "./usePolledQueue";

/**
 * The responder console's frame: the top bar of docs/design/assets/responder-queue.png.
 *
 * It polls the queue and says how fresh that is. The ranked queue itself (US5) renders inside
 * <main> from the snapshot; its cards and tally are built against the endpoint, not against
 * invented rows.
 */
export function App() {
  const { connection, lastSuccessAt } = usePolledQueue();
  const now = useNow();

  return (
    <>
      <header className="bar">
        <div className="mark">
          <Mark />
          GridLock
        </div>
        <h1>Responder queue</h1>
        <LiveIndicator connection={connection} lastSuccessAt={lastSuccessAt} now={now} />
      </header>
      <main className="desk" aria-labelledby="queue-heading">
        <h2 id="queue-heading" className="visually-hidden">
          Open reports, most urgent first
        </h2>
        {connection === "offline" ? <OfflineNotice lastSuccessAt={lastSuccessAt} /> : null}
      </main>
    </>
  );
}
