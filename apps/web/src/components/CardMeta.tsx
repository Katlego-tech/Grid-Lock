import type { Tier } from "@gridlock/contracts";

import { cn } from "../lib/cn";
import type { QueueGroup } from "../queue";
import { Age } from "./Age";
import { CorroborationCount } from "./CorroborationCount";
import { LocationLabel } from "./LocationLabel";

export interface CardMetaProps {
  group: QueueGroup;
  tier: Tier;
  now: Date;
  desk: boolean;
}

/** The card's evidence row: how many reports, how old, and where (no grid cell below 1024 px). */
export function CardMeta({ group, tier, now, desk }: CardMetaProps) {
  return (
    <div
      className={cn(
        "mt-2 flex flex-wrap items-center text-ink-muted",
        desk ? "gap-x-[22px] gap-y-1.5 text-sm" : "gap-x-s4 gap-y-s1 text-[13.5px]",
      )}
    >
      <CorroborationCount tier={tier} count={group.corroborationCount} />
      <Age now={now} receivedAt={group.oldestReceivedAt} clock />
      <LocationLabel item={group.lead} compact={!desk} />
    </div>
  );
}
