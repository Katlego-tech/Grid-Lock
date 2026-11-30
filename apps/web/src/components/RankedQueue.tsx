import type { TierBand as TierBandData } from "../queue";
import type { CardControls } from "./cardControls";
import { EmptyQueue } from "./EmptyQueue";
import { TierBand } from "./TierBand";

export interface RankedQueueProps {
  bands: readonly TierBandData[];
  lastSuccessAt: Date;
  now: Date;
  controls: CardControls;
}

/** The open reports in the order the server ranked them, or the empty state. */
export function RankedQueue({ bands, lastSuccessAt, now, controls }: RankedQueueProps) {
  if (bands.length === 0) return <EmptyQueue lastSuccessAt={lastSuccessAt} />;
  return (
    <div className="flex flex-col gap-3.5">
      {bands.map((band, index) => (
        <TierBand key={`${index}-${band.tier}`} band={band} now={now} controls={controls} />
      ))}
    </div>
  );
}
