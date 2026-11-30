import { Panel, PanelHeading, PanelText } from "./Panel";

/** Frame G's panel: a red rule, `Not sent`, and what to do. */
export function RejectedBanner() {
  return (
    <Panel rule="error">
      <PanelHeading>Not sent</PanelHeading>
      <PanelText>
        GridLock couldn't accept this report as it is. Your text is kept below. Check it and send
        again.
      </PanelText>
    </Panel>
  );
}
