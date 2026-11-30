import type { TierBand } from "../queue";
import type { Connection } from "../usePolledQueue";
import { cn } from "../lib/cn";
import { Mark } from "../Mark";
import { LiveIndicator } from "./LiveIndicator";
import { PageTitle } from "./PageTitle";
import { TierTally } from "./TierTally";

export interface TopBarProps {
  desk: boolean;
  bands: readonly TierBand[];
  connection: Connection;
  lastSuccessAt: Date | null;
  now: Date;
}

/**
 * Desk: the 60 px bar with the page title and the tally. Below 1024 px: the 52 px bar with the
 * mark and a compact live indicator only.
 */
export function TopBar({ desk, bands, connection, lastSuccessAt, now }: TopBarProps) {
  return (
    <header
      className={cn(
        "flex items-center bg-ink text-white",
        desk ? "h-[60px] gap-[28px] px-[28px]" : "h-[52px] gap-3 px-s4",
      )}
    >
      <a
        href="/"
        className={cn(
          "flex min-h-hit items-center gap-2.5 font-display font-bold tracking-[.01em]",
          desk ? "text-[26px]" : "text-[22px]",
        )}
      >
        <Mark />
        GridLock
      </a>
      <PageTitle visible={desk} />
      {desk ? <TierTally bands={bands} /> : null}
      <LiveIndicator
        connection={connection}
        lastSuccessAt={lastSuccessAt}
        now={now}
        compact={!desk}
      />
    </header>
  );
}
