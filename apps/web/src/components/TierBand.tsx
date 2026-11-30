import { useId } from "react";

import type { TierBand as TierBandData } from "../queue";
import type { CardControls } from "./cardControls";
import { GroupCard } from "./GroupCard";
import { TIER_VIEW } from "./tier";
import { cn } from "../lib/cn";

export interface TierBandProps {
  band: TierBandData;
  now: Date;
  controls: CardControls;
}

/** A section per tier: the vertical spine (name, card count) and its stacked cards. */
export function TierBand({ band, now, controls }: TierBandProps) {
  const nameId = useId();
  const view = TIER_VIEW[band.tier];
  return (
    <section aria-labelledby={nameId} className="grid grid-cols-[var(--spacing-rail)_1fr]">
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
        <b className="font-display text-xl font-bold">{band.groups.length}</b>
      </h2>
      <div className="flex flex-col gap-0.5 overflow-hidden rounded-r-gl border border-l-0 border-rule bg-rule">
        {band.groups.map((group) => (
          <GroupCard
            key={group.groupId}
            group={group}
            tier={band.tier}
            now={now}
            controls={controls}
          />
        ))}
      </div>
    </section>
  );
}
