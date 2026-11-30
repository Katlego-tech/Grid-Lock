// The acknowledge call's outcomes (docs/design/responder-console.md sections 4, 5 and 6.3).

/** How an acknowledge ended: the report is gone, or the request failed in one of two ways. */
export type AckOutcome = "removed" | "unreachable" | "rejected";

/** The two ways an acknowledge can fail, and so the two messages under a card. */
export type AckFailure = "unreachable" | "rejected";

export const ACK_FAILURE_COPY: Record<AckFailure, string> = {
  unreachable: "Not acknowledged: GridLock couldn't be reached. Try again.",
  rejected: "Not acknowledged: GridLock returned an error. Try again.",
};

/** A 10 s silence is treated exactly like a network error. */
export const ACK_TIMEOUT_MS = 10_000;

/**
 * 200, 404 and 409 all mean "this is not open any more"; any other answer (5xx, or a 4xx such as
 * 422) means it was not acknowledged.
 */
export function outcomeForStatus(status: number): AckOutcome {
  if (status === 404 || status === 409) return "removed";
  if (status >= 200 && status < 300) return "removed";
  return "rejected";
}
