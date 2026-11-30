import type { QueueItem, QueueResponse } from "@gridlock/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

import { groupQueue, reviewHeadline } from "./queue";

// The poll loop of docs/design/responder-console.md section 4 and the connection states of
// section 5. Components below the screen never fetch; they read what this hook returns.

export type Connection = "connecting" | "live" | "stale" | "offline";

/** The two lists of one successful poll; they replace the previous pair together. */
export interface QueueSnapshot {
  active: QueueItem[];
  review: QueueItem[];
}

export interface PolledQueue {
  /** null until the first poll succeeds. */
  snapshot: QueueSnapshot | null;
  connection: Connection;
  lastSuccessAt: Date | null;
  /** Polls at once, e.g. after an acknowledge; the poll in flight is abandoned, not failed. */
  pollNow: () => void;
}

const ACTIVE_URL = "/api/queue?state=active&limit=200";
const REVIEW_URL = "/api/queue?state=needs_review&limit=200";
const POLL_GAP_MS = 2000;
const TIMEOUT_MS = 5000;
const OFFLINE_AFTER_MS = 10_000;
const TICK_MS = 1000;

interface State {
  snapshot: QueueSnapshot | null;
  connection: Connection;
  lastSuccessAt: Date | null;
}

const INITIAL: State = { snapshot: null, connection: "connecting", lastSuccessAt: null };

function isQueueResponse(value: unknown): value is QueueResponse {
  return (
    typeof value === "object" &&
    value !== null &&
    Array.isArray((value as { items?: unknown }).items)
  );
}

async function fetchItems(url: string, signal: AbortSignal): Promise<QueueItem[]> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  const body: unknown = await response.json();
  if (!isQueueResponse(body)) throw new Error(`${url} did not answer {items: [...]}`);
  return body.items;
}

/** The two requests, as one unit: it throws unless both answered with a list the console accepts. */
async function fetchSnapshot(signal: AbortSignal, abortAll: () => void): Promise<QueueSnapshot> {
  const request = (url: string) =>
    fetchItems(url, signal).catch((error: unknown) => {
      // One failure already fails the poll; do not leave the other request running.
      abortAll();
      throw error;
    });
  // allSettled, not all: the poll has not settled until both requests have.
  const [active, review] = await Promise.allSettled([request(ACTIVE_URL), request(REVIEW_URL)]);
  if (active.status === "rejected") throw active.reason;
  if (review.status === "rejected") throw review.reason;
  // Throws QueueContractError for an active item without a tier, or a review item without a reason.
  groupQueue(active.value);
  for (const item of review.value) reviewHeadline(item);
  return { active: active.value, review: review.value };
}

function afterFailure(connection: Connection): Connection {
  // Never Live to Offline in one step; Stale is the one-failure warning.
  return connection === "live" ? "stale" : "offline";
}

export function usePolledQueue(): PolledQueue {
  const [state, setState] = useState<State>(INITIAL);
  const pollNowRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    let disposed = false;
    // Authoritative copy, so a timer callback reads the current state without a stale closure.
    let current = INITIAL;
    // Bumped by every poll; an answer carrying an older number belongs to an abandoned poll.
    let generation = 0;
    let controller: AbortController | null = null;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    let nextPollTimer: ReturnType<typeof setTimeout> | undefined;

    const commit = (next: State) => {
      current = next;
      setState(next);
    };

    const abandon = () => {
      generation += 1;
      clearTimeout(timeoutTimer);
      clearTimeout(nextPollTimer);
      controller?.abort();
      controller = null;
    };

    const poll = () => {
      abandon();
      const mine = generation;
      const own = new AbortController();
      controller = own;
      timeoutTimer = setTimeout(() => own.abort(), TIMEOUT_MS);

      void fetchSnapshot(own.signal, () => own.abort())
        .then(
          (snapshot) => {
            if (disposed || mine !== generation) return;
            commit({ snapshot, connection: "live", lastSuccessAt: new Date() });
          },
          () => {
            if (disposed || mine !== generation) return;
            commit({ ...current, connection: afterFailure(current.connection) });
          },
        )
        .finally(() => {
          if (disposed || mine !== generation) return;
          clearTimeout(timeoutTimer);
          nextPollTimer = setTimeout(poll, POLL_GAP_MS);
        });
    };

    const tick = setInterval(() => {
      const { connection, lastSuccessAt } = current;
      if (
        connection === "stale" &&
        lastSuccessAt !== null &&
        Date.now() - lastSuccessAt.getTime() >= OFFLINE_AFTER_MS
      ) {
        commit({ ...current, connection: "offline" });
      }
    }, TICK_MS);

    pollNowRef.current = () => {
      if (!disposed) poll();
    };
    poll();

    return () => {
      disposed = true;
      abandon();
      clearInterval(tick);
      pollNowRef.current = () => undefined;
    };
  }, []);

  const pollNow = useCallback(() => pollNowRef.current(), []);
  return { ...state, pollNow };
}

/** The current time, re-rendered every `intervalMs`, so ages and the clock keep moving. */
export function useNow(intervalMs = 1000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}
