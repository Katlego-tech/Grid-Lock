import type { QueueGroup } from "../queue";
import { cn } from "../lib/cn";
import { expanderLabel, formatClock } from "../queue";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./ui/collapsible";

const FOOTNOTE =
  "Grouped because they were sent from the same or a neighbouring cell (about 350 m), each within 15 minutes of the last.";

export interface GroupReportsProps {
  group: QueueGroup;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Below 1024 px the trigger sits closer to the meta above it. */
  desk: boolean;
}

/**
 * The expander of a group with two or more open reports: the trigger and the rows. The root
 * draws no box, so both land in the card's grid.
 */
export function GroupReports({ group, open, onOpenChange, desk }: GroupReportsProps) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="contents">
      <CollapsibleTrigger
        className={cn(
          "col-span-full inline-flex min-h-hit cursor-pointer items-center gap-1.5 justify-self-start text-sm font-bold text-ink underline underline-offset-[3px]",
          !desk && "-mt-1.5",
        )}
      >
        {expanderLabel(group.size, open)}
      </CollapsibleTrigger>
      <CollapsibleContent className="col-span-full mt-0.5 rounded-[4px] bg-surface-sunk px-3.5 py-3">
        <ol className="grid list-none gap-2">
          {group.items.map((item) => (
            <li
              key={item.report_id}
              className="grid grid-cols-[58px_1fr] text-[15px] leading-[1.4]"
            >
              <time
                dateTime={item.received_at}
                className="mt-px font-mono text-[13px] text-ink-muted"
              >
                {formatClock(new Date(item.received_at))}
              </time>
              <q className="break-words whitespace-pre-wrap">{item.description}</q>
            </li>
          ))}
        </ol>
        <p className="mt-2.5 text-[13px] text-ink-muted">{FOOTNOTE}</p>
      </CollapsibleContent>
    </Collapsible>
  );
}
