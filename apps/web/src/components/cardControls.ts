import type { AckFailure, AckOutcome } from "../ack";

/**
 * What QueueScreen hands down so cards and review items can show and report their own state.
 * Keys are a group's `groupId` (cards) or a report's `report_id` (review items).
 */
export interface CardControls {
  expanded: ReadonlySet<string>;
  failures: ReadonlyMap<string, AckFailure>;
  setExpanded: (groupId: string, open: boolean) => void;
  ackStarted: (key: string) => void;
  /** `reportIds` are the reports the card held when the button was pressed. */
  ackSettled: (key: string, reportIds: readonly string[], outcome: AckOutcome) => void;
}
