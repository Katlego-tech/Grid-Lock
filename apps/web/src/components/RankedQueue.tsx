import { cn } from "../lib/cn";
import type { TierBand as TierBandData } from "../queue";
import type { CardControls } from "./cardControls";
import { EmptyQueue } from "./EmptyQueue";
import { TierBand } from "./TierBand";

export interface RankedQueueProps {
  bands: readonly TierBandData[];
  lastSuccessAt: Date;
  now: Date;
  controls: CardControls;
  desk: boolean;
}

/** The open reports in the order the server ranked them, or the empty state. */
export function RankedQueue({ bands, lastSuccessAt, now, controls, desk }: RankedQueueProps) {
  if (bands.length === 0) return <EmptyQueue lastSuccessAt={lastSuccessAt} desk={desk} />;
  return (
    <div className={cn("flex flex-col", desk ? "gap-3.5" : "gap-s3 p-s3")}>
      {bands.map((band, index) => (
        <TierBand
          key={`${index}-${band.tier}`}
          band={band}
          now={now}
          controls={controls}
          desk={desk}
        />
      ))}
    </div>
  );
}
