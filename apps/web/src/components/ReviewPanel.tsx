import type { QueueItem } from "@gridlock/contracts";
import { useId } from "react";

import type { CardControls } from "./cardControls";
import { ReviewItem } from "./ReviewItem";

export interface ReviewPanelProps {
  items: readonly QueueItem[];
  now: Date;
  controls: CardControls;
}

/** The desk aside: reports GridLock could not rank, always in view beside the queue. */
export function ReviewPanel({ items, now, controls }: ReviewPanelProps) {
  const headingId = useId();
  return (
    <aside
      aria-labelledby={headingId}
      className="overflow-hidden rounded-gl border border-rule bg-surface"
    >
      <div className="hatch" aria-hidden="true" />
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
        <ul className="divide-y divide-rule">
          {items.map((item) => (
            <ReviewItem key={item.report_id} item={item} now={now} controls={controls} />
          ))}
        </ul>
      )}
    </aside>
  );
}
