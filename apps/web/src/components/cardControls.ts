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
  ackSettled: (key: string, outcome: AckOutcome) => void;
}
