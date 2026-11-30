import type { QueueItem } from "@gridlock/contracts";

import { cn } from "../lib/cn";
import { locationLabel } from "../queue";

/** The location line; the grid cell is set in the mono face, unknown ones in italic. */
export function LocationLabel({
  item,
  compact,
}: {
  item: Pick<QueueItem, "state" | "location_confidence" | "grid_cell">;
  /** Below 1024 px the grid cell is left out. */
  compact?: boolean;
}) {
  const location = locationLabel(item, { compact });
  return (
    <span className={cn(location.italic && "italic")}>
      {location.cell === null ? (
        location.text
      ) : (
        <>
          {location.label} · <code className="font-mono text-[13px]">{location.cell}</code>
        </>
      )}
    </span>
  );
}
