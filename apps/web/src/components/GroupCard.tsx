import type { Tier } from "@gridlock/contracts";
import { useId } from "react";

import { ACK_FAILURE_COPY } from "../ack";
import { cn } from "../lib/cn";
import { ackTarget, ackVariant, type QueueGroup } from "../queue";
import { AckButton } from "./AckButton";
import { CardMeta } from "./CardMeta";
import type { CardControls } from "./cardControls";
import { GroupReports } from "./GroupReports";

export interface GroupCardProps {
  group: QueueGroup;
  tier: Tier;
  now: Date;
  controls: CardControls;
  desk: boolean;
}

/**
 * One ranked card: the lead's reason, its evidence, and the acknowledge for the whole group.
 * Desk: the button sits beside the text. Below 1024 px: one column, the expander above a
 * full-width button.
 */
export function GroupCard({ group, tier, now, controls, desk }: GroupCardProps) {
  const headlineId = useId();
  const failure = controls.failures.get(group.groupId);

  const ack = (
    <AckButton
      target={ackTarget(group)}
      variant={ackVariant(tier)}
      block={!desk}
      describedBy={headlineId}
      onStart={() => controls.ackStarted(group.groupId)}
      onSettled={(outcome) =>
        controls.ackSettled(
          group.groupId,
          group.items.map((item) => item.report_id),
          outcome,
        )
      }
    />
  );
  const reports =
    group.size >= 2 ? (
      <GroupReports
        group={group}
        open={controls.expanded.has(group.groupId)}
        onOpenChange={(open) => controls.setExpanded(group.groupId, open)}
        desk={desk}
      />
    ) : null;

  return (
    <article
      aria-labelledby={headlineId}
      className={cn(
        "grid flex-1 bg-surface",
        desk
          ? "grid-cols-[1fr_auto] items-start gap-x-6 gap-y-2 pt-4 pr-[18px] pb-[15px] pl-5"
          : "grid-cols-1 gap-2.5 p-3.5",
      )}
    >
      <div>
        <p
          id={headlineId}
          className={cn(
            "max-w-[62ch] break-words whitespace-pre-wrap leading-[1.4] font-bold",
            desk ? "text-lg" : "text-[17px]",
          )}
        >
          {group.lead.reason}
        </p>
        <CardMeta group={group} tier={tier} now={now} desk={desk} />
      </div>
      {desk ? ack : reports}
      {desk ? reports : ack}
      {failure === undefined ? null : (
        <p role="alert" className="col-span-full text-sm font-bold text-tier-critical">
          {ACK_FAILURE_COPY[failure]}
        </p>
      )}
    </article>
  );
}
