import type { Tier } from "@gridlock/contracts";

import type { QueueGroup } from "../queue";
import { Age } from "./Age";
import { CorroborationCount } from "./CorroborationCount";
import { LocationLabel } from "./LocationLabel";

/** The card's evidence row: how many reports, how old, and where. */
export function CardMeta({ group, tier, now }: { group: QueueGroup; tier: Tier; now: Date }) {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-[22px] gap-y-1.5 text-sm text-ink-muted">
      <CorroborationCount tier={tier} count={group.corroborationCount} />
      <Age now={now} receivedAt={group.oldestReceivedAt} clock />
      <LocationLabel item={group.lead} />
    </div>
  );
}
