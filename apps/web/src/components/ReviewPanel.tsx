import type { QueueItem } from "@gridlock/contracts";
import { useId } from "react";

import type { CardControls } from "./cardControls";
import { ReviewItem } from "./ReviewItem";

export interface ReviewPanelProps {
  items: readonly QueueItem[];
  now: Date;
  controls: CardControls;
  desk: boolean;
}

/**
 * The unranked reports. Desk: the aside beside the queue, with its hatch and header. Below
 * 1024 px: just the items, which the ReviewStrip shows under its own header.
 */
export function ReviewPanel({ items, now, controls, desk }: ReviewPanelProps) {
  const headingId = useId();
  const list = (
    <ul
      className={
        desk ? "divide-y divide-rule" : "divide-y divide-rule border-b border-rule bg-surface"
      }
    >
      {items.map((item) => (
        <ReviewItem key={item.report_id} item={item} now={now} controls={controls} desk={desk} />
      ))}
    </ul>
  );
  if (!desk) return list;

  return (
    <aside
      aria-labelledby={headingId}
      className="overflow-hidden rounded-gl border border-rule bg-surface"
    >
      <div className="hatch h-[10px]" aria-hidden="true" />
      <div className="border-b border-rule px-[18px] pt-3.5 pb-3">
        <h2
          id={headingId}
          className="flex items-baseline gap-2.5 font-display text-xl font-bold tracking-[.04em] uppercase"
        >
          Needs review <b>{items.length}</b>
        </h2>
        {items.length >= 1 ? (
          <p className="mt-0.5 text-sm text-ink-muted">
            Not ranked. GridLock couldn&apos;t assign a tier, so read these yourself.
          </p>
        ) : null}
      </div>
      {items.length === 0 ? (
        <p className="p-[18px] text-md">Nothing is waiting for review.</p>
      ) : (
        list
      )}
    </aside>
  );
}
