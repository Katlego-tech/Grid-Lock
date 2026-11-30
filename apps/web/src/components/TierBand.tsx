import { useId } from "react";

import { cn } from "../lib/cn";
import type { TierBand as TierBandData } from "../queue";
import type { CardControls } from "./cardControls";
import { GroupCard } from "./GroupCard";
import { TIER_VIEW } from "./tier";

export interface TierBandProps {
  band: TierBandData;
  now: Date;
  controls: CardControls;
  desk: boolean;
}

/**
 * A section per tier. Desk: a vertical spine with the name and the card count beside the cards.
 * Below 1024 px: a horizontal header above them.
 */
export function TierBand({ band, now, controls, desk }: TierBandProps) {
  const nameId = useId();
  const view = TIER_VIEW[band.tier];
  const count = band.groups.length;
  return (
    <section
      aria-labelledby={nameId}
      className={desk ? "grid grid-cols-[var(--spacing-rail)_1fr]" : undefined}
    >
      {desk ? (
        <h2
          className={cn(
            "flex flex-col items-center justify-between rounded-l-gl pt-s3 pb-2.5",
            view.spine,
          )}
        >
          <span
            id={nameId}
            className="rotate-180 font-display text-[19px] font-bold tracking-[.09em] whitespace-nowrap uppercase [writing-mode:vertical-rl]"
          >
            {view.name}
          </span>
          <b className="font-display text-xl font-bold">{count}</b>
        </h2>
      ) : (
        <h2
          className={cn(
            "flex justify-between rounded-t-gl px-s3 py-[5px] font-display text-[17px] font-bold tracking-[.09em] uppercase",
            view.spine,
          )}
        >
          <span id={nameId}>{view.name}</span>
          <span>{count}</span>
        </h2>
      )}
      <div
        className={cn(
          "flex flex-col gap-0.5 overflow-hidden border border-rule bg-rule",
          desk ? "rounded-r-gl border-l-0" : "rounded-b-gl",
        )}
      >
        {band.groups.map((group) => (
          <GroupCard
            key={group.groupId}
            group={group}
            tier={band.tier}
            now={now}
            controls={controls}
            desk={desk}
          />
        ))}
      </div>
    </section>
  );
}
