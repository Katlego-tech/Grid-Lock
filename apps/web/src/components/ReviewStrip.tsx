import type { QueueItem } from "@gridlock/contracts";
import { useId, useState } from "react";

import { cn } from "../lib/cn";
import { stripLabel, stripSubline } from "../queue";
import type { CardControls } from "./cardControls";
import { ReviewPanel } from "./ReviewPanel";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible";

export interface ReviewStripProps {
  items: readonly QueueItem[];
  now: Date;
  controls: CardControls;
}

/**
 * Needs review below 1024 px: a strip above the bands that says how many need review and how
 * old the oldest is, and opens the items under it (hidden by default). With nothing to review
 * it is the label alone.
 */
export function ReviewStrip({ items, now, controls }: ReviewStripProps) {
  const headingId = useId();
  const [open, setOpen] = useState(false);
  const count = items.length;
  // Hidden by default (section 5): once the strip empties, the next item arrives closed.
  if (open && count === 0) setOpen(false);
  const subline = stripSubline(items, now);

  return (
    <aside aria-labelledby={headingId}>
      <Collapsible open={open && count > 0} onOpenChange={setOpen}>
        <div className="flex items-stretch border-b border-rule bg-surface">
          <div className="hatch w-[10px]" aria-hidden="true" />
          <div className="flex-1 px-3.5 py-[11px]">
            <h2
              id={headingId}
              className={cn(
                "font-display font-bold tracking-[.04em] uppercase",
                count === 0 ? "text-lg" : "text-xl",
              )}
            >
              {stripLabel(count)}
            </h2>
            {subline === null ? null : <p className="text-[13px] text-ink-muted">{subline}</p>}
          </div>
          {count === 0 ? null : (
            <CollapsibleTrigger
              aria-describedby={headingId}
              className="min-h-hit min-w-hit cursor-pointer px-3.5 text-[15px] font-bold underline underline-offset-[3px]"
            >
              {open ? "Hide" : "Show"}
            </CollapsibleTrigger>
          )}
        </div>
        {count === 0 ? null : (
          <CollapsibleContent>
            <ReviewPanel items={items} now={now} controls={controls} desk={false} />
          </CollapsibleContent>
        )}
      </Collapsible>
    </aside>
  );
}
