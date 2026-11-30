import type { PendingSubmission, Receipt, SubmissionEvent, SubmissionState } from "./submission";
import { restore, submissionReducer } from "./submission";

const request = { description: "Smoke over the taxi rank", coords: null, landmark: "Main St" };
const pending: PendingSubmission = {
  idempotencyKey: "11111111-1111-4111-8111-111111111111",
  request,
  savedAt: "2026-11-30T10:00:00.000Z",
  attempts: 0,
};
const receipt: Receipt = {
  report_id: "22222222-2222-4222-8222-222222222222",
  received_at: "2026-11-30T10:00:05.000Z",
  description: request.description,
};

const states: Record<SubmissionState["status"], SubmissionState> = {
  Composing: { status: "Composing", draftText: "abc" },
  Saved: { status: "Saved", pending },
  Sending: { status: "Sending", pending },
  QueuedOffline: { status: "QueuedOffline", pending },
  Accepted: { status: "Accepted", receipt },
  Rejected: { status: "Rejected", draftText: "kept text" },
};

const events: Record<SubmissionEvent["type"], SubmissionEvent> = {
  SEND: { type: "SEND", pending },
  CONNECTED: { type: "CONNECTED" },
  NOT_CONNECTED: { type: "NOT_CONNECTED" },
  ACCEPTED: { type: "ACCEPTED", receipt },
  REJECTED: { type: "REJECTED" },
  FAILED: { type: "FAILED" },
  RETRY: { type: "RETRY" },
  SEND_ANOTHER: { type: "SEND_ANOTHER" },
  EDIT: { type: "EDIT", draftText: "edited" },
  TYPE: { type: "TYPE", draftText: "typed" },
};

// Exactly the drawn transitions of reporter-app §4.1 (plus TYPE, which is a self-loop on Composing).
const drawn: Record<string, SubmissionState> = {
  "Composing/SEND": { status: "Saved", pending },
  "Composing/TYPE": { status: "Composing", draftText: "typed" },
  "Saved/CONNECTED": { status: "Sending", pending: { ...pending, attempts: 1 } },
  "Saved/NOT_CONNECTED": { status: "QueuedOffline", pending },
  "Sending/ACCEPTED": { status: "Accepted", receipt },
  "Sending/REJECTED": { status: "Rejected", draftText: request.description },
  "Sending/FAILED": { status: "QueuedOffline", pending },
  "QueuedOffline/RETRY": { status: "Sending", pending: { ...pending, attempts: 1 } },
  "Accepted/SEND_ANOTHER": { status: "Composing", draftText: "" },
  "Rejected/EDIT": { status: "Composing", draftText: "edited" },
};

describe("submissionReducer: every (state, event) pair", () => {
  const cases = Object.entries(states).flatMap(([s, state]) =>
    Object.entries(events).map(([e, event]) => [s, e, state, event] as const),
  );

  it("covers all 6 states x 10 events", () => {
    expect(cases).toHaveLength(60);
  });

  it.each(cases)("%s + %s", (s, e, state, event) => {
    const next = submissionReducer(state, event);
    const expected = drawn[`${s}/${e}`];
    if (expected === undefined) {
      expect(next).toBe(state); // not drawn: the same object, unchanged
    } else {
      expect(next).toEqual(expected);
    }
  });

  it("draws exactly 10 transitions", () => {
    const changed = cases.filter(([s, e]) => drawn[`${s}/${e}`] !== undefined);
    expect(changed).toHaveLength(Object.keys(drawn).length);
  });
});

describe("submissionReducer details", () => {
  it("refuses SEND with a blank description", () => {
    const state = states.Composing;
    const blank = { ...pending, request: { ...request, description: "  \n " } };
    expect(submissionReducer(state, { type: "SEND", pending: blank })).toBe(state);
  });

  it("increments attempts on every move into Sending", () => {
    let s: SubmissionState = { status: "Saved", pending };
    s = submissionReducer(s, { type: "CONNECTED" });
    s = submissionReducer(s, { type: "FAILED" });
    s = submissionReducer(s, { type: "RETRY" });
    s = submissionReducer(s, { type: "FAILED" });
    s = submissionReducer(s, { type: "RETRY" });
    expect(s).toMatchObject({ status: "Sending", pending: { attempts: 3 } });
  });

  it("keeps the idempotency key across every transition", () => {
    let s: SubmissionState = { status: "Saved", pending };
    s = submissionReducer(s, { type: "NOT_CONNECTED" });
    s = submissionReducer(s, { type: "RETRY" });
    s = submissionReducer(s, { type: "FAILED" });
    expect(s).toMatchObject({ pending: { idempotencyKey: pending.idempotencyKey } });
  });

  it("does not mutate the previous state", () => {
    const state = states.QueuedOffline;
    submissionReducer(state, { type: "RETRY" });
    expect(state).toEqual({ status: "QueuedOffline", pending });
  });
});

describe("restore", () => {
  it("is QueuedOffline when a pending submission exists, ignoring any draft", () => {
    expect(restore(pending, "stale")).toEqual({ status: "QueuedOffline", pending });
  });
  it("is Composing with the saved draft", () => {
    expect(restore(null, "half typed")).toEqual({ status: "Composing", draftText: "half typed" });
  });
  it("is Composing with an empty draft when nothing is stored", () => {
    expect(restore(null, null)).toEqual({ status: "Composing", draftText: "" });
  });
});
