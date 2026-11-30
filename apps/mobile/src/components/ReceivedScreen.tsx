import type { Receipt } from "../submission";
import { formatClock } from "../time";
import { useAnnounce } from "../useAnnounce";
import { Hint, Muted, Panel, PanelHeading, PanelText, Quote, Time } from "./Panel";
import { ReferenceId } from "./ReferenceId";
import { Screen } from "./Screen";
import { SendButton } from "./SendButton";

/** Frame F: the server has the report; the reporter keeps its reference id. */
export function ReceivedScreen({
  receipt,
  onSendAnother,
}: {
  receipt: Receipt;
  onSendAnother: () => void;
}) {
  useAnnounce("Report received. Neighbourhood responders can see it now.");
  return (
    <Screen foot={<SendButton ghost label="Send another report" onPress={onSendAnother} />}>
      <Panel rule="ok">
        <PanelHeading>Report received</PanelHeading>
        <PanelText>Neighbourhood responders can see it now.</PanelText>
        <Muted>
          Received <Time>{formatClock(receipt.received_at, true)}</Time>
        </Muted>
        <ReferenceId id={receipt.report_id} />
        <Quote>{receipt.description}</Quote>
      </Panel>
      <Hint>GridLock ranks reports for responders. It doesn't call the police for you.</Hint>
    </Screen>
  );
}
