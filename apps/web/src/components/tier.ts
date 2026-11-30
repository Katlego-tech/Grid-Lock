import type { Tier } from "@gridlock/contracts";

// How a tier is named and coloured (docs/design/responder-console.md section 6.3, "Spine",
// "Tally chip"). Colours are theme classes over tokens.css; none is typed here.
export interface TierView {
  name: string;
  chip: string;
  /** The spine / band header fill and the ink on it. */
  spine: string;
  /** The corroboration dots and the tally swatch. */
  dot: string;
}

export const TIER_VIEW: Record<Tier, TierView> = {
  CRITICAL_DISPATCH: {
    name: "Critical dispatch",
    chip: "CRIT",
    spine: "bg-tier-critical text-white",
    dot: "bg-tier-critical",
  },
  URGENT: {
    name: "Urgent",
    chip: "URG",
    spine: "bg-tier-urgent text-ink",
    dot: "bg-tier-urgent inset-ring-1 inset-ring-ink/25",
  },
  ADVISORY: {
    name: "Advisory",
    chip: "ADV",
    spine: "bg-tier-advisory text-white",
    dot: "bg-tier-advisory",
  },
  MONITOR: {
    name: "Monitor",
    chip: "MON",
    spine: "bg-tier-monitor text-white",
    dot: "bg-tier-monitor",
  },
};
