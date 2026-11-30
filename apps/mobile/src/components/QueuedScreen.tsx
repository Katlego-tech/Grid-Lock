import type { PendingSubmission } from "../submission";
import { formatClock } from "../time";
import { Hint, Muted, Panel, PanelHeading, PanelText, Quote, Time } from "./Panel";
import { Screen } from "./Screen";
import { SendButton } from "./SendButton";

function locationLine({ coords, landmark }: PendingSubmission["request"]): string {
  if (coords !== null) return "Phone location attached";
  if (landmark !== null) return `Place: ${landmark}`;
  return "No location";
}

/** Frame E: saved on the phone, not sent yet. */
export function QueuedScreen({
  pending,
  onTryNow,
}: {
  pending: PendingSubmission;
  onTryNow: () => void;
}) {
  return (
    <Screen foot={<SendButton ghost label="Try now" onPress={onTryNow} />}>
      <Panel rule="hatch">
        <PanelHeading>Not sent yet</PanelHeading>
        <PanelText>
          Your phone has no signal. GridLock saved this report and sends it as soon as you're back
          online.
        </PanelText>
        <Quote>{pending.request.description}</Quote>
        <Muted>
          Saved <Time>{formatClock(pending.savedAt)}</Time> · {locationLine(pending.request)} ·
          Trying again every 15 seconds
        </Muted>
      </Panel>
      <Hint>
        Keep GridLock open if you can. If you close it, it tries again the next time you open it.
      </Hint>
    </Screen>
  );
}
