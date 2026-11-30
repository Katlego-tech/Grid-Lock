import type { TierBand } from "../queue";
import type { Connection } from "../usePolledQueue";
import { Mark } from "../Mark";
import { LiveIndicator } from "./LiveIndicator";
import { TierTally } from "./TierTally";

export interface TopBarProps {
  bands: readonly TierBand[];
  connection: Connection;
  lastSuccessAt: Date | null;
  now: Date;
}

/** The 60 px bar: mark, page title, tally of the open bands, live indicator. */
export function TopBar({ bands, connection, lastSuccessAt, now }: TopBarProps) {
  return (
    <header className="flex h-[60px] items-center gap-[28px] bg-ink px-[28px] text-white">
      <a
        href="/"
        className="flex min-h-hit items-center gap-2.5 font-display text-[26px] font-bold tracking-[.01em]"
      >
        <Mark />
        GridLock
      </a>
      <h1 id="page-title" className="text-md font-normal text-bar-muted">
        Responder queue
      </h1>
      <TierTally bands={bands} />
      <LiveIndicator connection={connection} lastSuccessAt={lastSuccessAt} now={now} />
    </header>
  );
}
