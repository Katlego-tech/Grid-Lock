import type { TierBand } from "../queue";
import { cn } from "../lib/cn";
import { TIER_VIEW } from "./tier";

/** One chip per band that exists: the tier's short name and its card count. */
export function TierTally({ bands }: { bands: readonly TierBand[] }) {
  if (bands.length === 0) return null;
  return (
    <ul aria-label="Open reports by tier" className="ml-2 flex gap-1.5">
      {bands.map((band, index) => {
        const view = TIER_VIEW[band.tier];
        return (
          <li
            key={`${index}-${band.tier}`}
            className="flex items-center gap-[7px] rounded-[4px] bg-bar-chip py-0.5 pr-2.5 pl-2 font-display text-[17px] font-semibold tracking-[.04em]"
          >
            <i className={cn("size-[9px] rounded-[2px]", view.dot)} aria-hidden="true" />
            <em className="font-medium text-bar-muted not-italic">{view.chip}</em>
            {band.groups.length}
          </li>
        );
      })}
    </ul>
  );
}
