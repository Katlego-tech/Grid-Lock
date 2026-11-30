import type { QueueItem } from "@gridlock/contracts";
import { useId } from "react";

import { ACK_FAILURE_COPY } from "../ack";
import { reviewAckTarget, reviewHeadline } from "../queue";
import { AckButton } from "./AckButton";
import { Age } from "./Age";
import type { CardControls } from "./cardControls";
import { LocationLabel } from "./LocationLabel";

export interface ReviewItemProps {
  item: QueueItem;
  now: Date;
  controls: CardControls;
}

/** One unranked report: why it has no tier, its age, what was sent, where, and acknowledge. */
export function ReviewItem({ item, now, controls }: ReviewItemProps) {
  const headlineId = useId();
  const failure = controls.failures.get(item.report_id);

  return (
    <li className="grid gap-2 px-[18px] pt-3.5 pb-4">
      <p className="flex justify-between gap-3 text-sm font-bold">
        <span id={headlineId}>{reviewHeadline(item)}</span>
        <span className="font-normal whitespace-nowrap">
          <Age now={now} receivedAt={item.received_at} />
        </span>
      </p>
      <blockquote className="text-md leading-[1.45]">
        <q className="break-words whitespace-pre-wrap">{item.description}</q>
      </blockquote>
      <div className="flex items-center justify-between text-sm text-ink-muted">
        <LocationLabel item={item} />
        <AckButton
          target={reviewAckTarget(item)}
          variant="outline"
          describedBy={headlineId}
          onStart={() => controls.ackStarted(item.report_id)}
          onSettled={(outcome) => controls.ackSettled(item.report_id, [item.report_id], outcome)}
        />
      </div>
      {failure === undefined ? null : (
        <p role="alert" className="text-sm font-bold text-tier-critical">
          {ACK_FAILURE_COPY[failure]}
        </p>
      )}
    </li>
  );
}
