import type { Tier } from "@gridlock/contracts";

import { dotCount, reportCountLabel } from "../queue";
import { TIER_VIEW } from "./tier";
import { cn } from "../lib/cn";

/** `min(count, 3)` dots in the tier colour, then `1 report` / `{n} reports`. */
export function CorroborationCount({ tier, count }: { tier: Tier; count: number }) {
  const dots = Array.from({ length: dotCount(count) }, (_, i) => i);
  return (
    <span className="inline-flex items-center gap-2 font-bold text-ink">
      <span className="inline-flex gap-[3px]" aria-hidden="true">
        {dots.map((i) => (
          <i key={i} className={cn("size-2 rounded-full", TIER_VIEW[tier].dot)} />
        ))}
      </span>
      {reportCountLabel(count)}
    </span>
  );
}
