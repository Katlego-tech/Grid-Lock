import type { ReportCreateRequest } from "./api";

/** A saved report, written to the phone before the first attempt (reporter-app design §3). */
export interface PendingSubmission {
  idempotencyKey: string;
  request: ReportCreateRequest;
  /** ISO time on the phone's clock. */
  savedAt: string;
  attempts: number;
}

export interface Receipt {
  report_id: string;
  received_at: string;
  description: string;
}

export type SubmissionState =
  | { status: "Composing"; draftText: string }
  | { status: "Saved"; pending: PendingSubmission }
  | { status: "Sending"; pending: PendingSubmission }
  | { status: "QueuedOffline"; pending: PendingSubmission }
  | { status: "Accepted"; receipt: Receipt }
  | { status: "Rejected"; draftText: string };

export type SubmissionEvent =
  | { type: "SEND"; pending: PendingSubmission }
  | { type: "CONNECTED" }
  | { type: "NOT_CONNECTED" }
  | { type: "ACCEPTED"; receipt: Receipt }
  | { type: "REJECTED" }
  | { type: "FAILED" }
  | { type: "RETRY" }
  | { type: "SEND_ANOTHER" }
  | { type: "EDIT"; draftText: string }
  | { type: "TYPE"; draftText: string };

/**
 * The §4.1 state machine. Only the drawn transitions change state; every other (state, event)
 * pair returns the same state object.
 */
export function submissionReducer(state: SubmissionState, event: SubmissionEvent): SubmissionState {
  switch (state.status) {
    case "Composing":
      if (event.type === "SEND" && event.pending.request.description.trim() !== "") {
        return { status: "Saved", pending: event.pending };
      }
      if (event.type === "TYPE") return { status: "Composing", draftText: event.draftText };
      return state;
    case "Saved":
      if (event.type === "CONNECTED") return sending(state.pending);
      if (event.type === "NOT_CONNECTED")
        return { status: "QueuedOffline", pending: state.pending };
      return state;
    case "Sending":
      if (event.type === "ACCEPTED") return { status: "Accepted", receipt: event.receipt };
      if (event.type === "REJECTED") {
        return { status: "Rejected", draftText: state.pending.request.description };
      }
      if (event.type === "FAILED") return { status: "QueuedOffline", pending: state.pending };
      return state;
    case "QueuedOffline":
      return event.type === "RETRY" ? sending(state.pending) : state;
    case "Accepted":
      return event.type === "SEND_ANOTHER" ? { status: "Composing", draftText: "" } : state;
    case "Rejected":
      return event.type === "EDIT" ? { status: "Composing", draftText: event.draftText } : state;
  }
}

function sending(pending: PendingSubmission): SubmissionState {
  return { status: "Sending", pending: { ...pending, attempts: pending.attempts + 1 } };
}

/** The state at launch: a stored submission is shown queued, else the saved draft (§5). */
export function restore(
  pending: PendingSubmission | null,
  draftText: string | null,
): SubmissionState {
  if (pending !== null) return { status: "QueuedOffline", pending };
  return { status: "Composing", draftText: draftText ?? "" };
}
