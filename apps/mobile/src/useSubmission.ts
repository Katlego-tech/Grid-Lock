import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo from "@react-native-community/netinfo";
import { randomUUID } from "expo-crypto";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { postReport, type ReportCreateRequest } from "./api";
import {
  restore,
  submissionReducer,
  type PendingSubmission,
  type SubmissionEvent,
  type SubmissionState,
} from "./submission";

const PENDING_KEY = "gridlock.pending";
const DRAFT_KEY = "gridlock.draft";
export const RETRY_INTERVAL_MS = 15_000;

/** Keys of the attempts running now, shared by every hook instance so a remount cannot double up. */
const inFlight = new Set<string>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** The stored JSON as a PendingSubmission, or null if it is anything else. */
function parsePending(raw: string): PendingSubmission | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value) || !isRecord(value.request)) return null;
  const { idempotencyKey, request, savedAt, attempts } = value;
  const { description, coords, landmark } = request;
  const coordsOk =
    coords === null ||
    (isRecord(coords) && typeof coords.lat === "number" && typeof coords.lon === "number");
  if (
    typeof idempotencyKey !== "string" ||
    typeof savedAt !== "string" ||
    typeof attempts !== "number" ||
    typeof description !== "string" ||
    !coordsOk ||
    !(landmark === null || typeof landmark === "string")
  ) {
    return null;
  }
  return value as unknown as PendingSubmission;
}

/** Removes the stored pending only if it is still the one with this key. */
async function removePendingIfSame(key: string, alsoRemove: string[] = []): Promise<boolean> {
  const raw = await AsyncStorage.getItem(PENDING_KEY);
  const current = raw === null ? null : parsePending(raw);
  if (current?.idempotencyKey !== key) return false;
  await AsyncStorage.multiRemove([PENDING_KEY, ...alsoRemove]);
  return true;
}

function logBackground(error: unknown) {
  console.error("GridLock: retry failed", error);
}

/**
 * Owns persistence, NetInfo, the 15 s timer and the request for one submission (reporter-app
 * design §4.1). The state lives in a ref as well as React state so event handlers always see the
 * current state, not the one from the render they were created in.
 */
export function useSubmission() {
  const [state, setState] = useState<SubmissionState>({ status: "Composing", draftText: "" });
  const [ready, setReady] = useState(false);
  const stateRef = useRef(state);
  const readyRef = useRef(false);
  const sendingRef = useRef(false);

  const apply = useCallback((event: SubmissionEvent) => {
    stateRef.current = submissionReducer(stateRef.current, event);
    setState(stateRef.current);
  }, []);

  const setRestored = useCallback((next: SubmissionState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  /**
   * One attempt on a Saved or queued submission: move into Sending, record the attempt, post,
   * then settle. Throws only for misconfiguration (a missing base URL), after queuing the report.
   */
  const attempt = useCallback(async () => {
    const before = stateRef.current;
    if (before.status !== "Saved" && before.status !== "QueuedOffline") return;
    const key = before.pending.idempotencyKey;
    if (inFlight.has(key)) return;
    inFlight.add(key);
    try {
      apply({ type: before.status === "Saved" ? "CONNECTED" : "RETRY" });
      const current = stateRef.current;
      if (current.status !== "Sending") return;
      const { pending } = current;
      try {
        // Best effort: the pending was already saved; this only records the attempt count.
        await AsyncStorage.setItem(PENDING_KEY, JSON.stringify(pending));
      } catch (error) {
        logBackground(error);
      }
      let result;
      try {
        result = await postReport(pending.request, pending.idempotencyKey);
      } catch (error) {
        // A misconfigured base URL must be loud, but the report stays queued.
        apply({ type: "FAILED" });
        throw error;
      }
      if (result.kind === "accepted") {
        try {
          await removePendingIfSame(key, [DRAFT_KEY]);
        } catch (error) {
          logBackground(error); // a leftover pending is replayed with the same key
        }
        apply({
          type: "ACCEPTED",
          receipt: {
            report_id: result.report_id,
            received_at: result.received_at,
            description: pending.request.description,
          },
        });
      } else if (result.kind === "rejected") {
        try {
          const raw = await AsyncStorage.getItem(PENDING_KEY);
          if (raw !== null && parsePending(raw)?.idempotencyKey === key) {
            await AsyncStorage.setItem(DRAFT_KEY, pending.request.description);
            await AsyncStorage.removeItem(PENDING_KEY);
          }
        } catch (error) {
          logBackground(error);
        }
        apply({ type: "REJECTED" });
      } else {
        apply({ type: "FAILED" });
      }
    } finally {
      inFlight.delete(key);
    }
  }, [apply]);

  /** An attempt started by a timer, a listener or launch: failures are logged, never unhandled. */
  const attemptInBackground = useCallback(() => attempt().catch(logBackground), [attempt]);

  // Launch: restore, and retry at once if a submission is waiting ("app opened").
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let restored: SubmissionState = { status: "Composing", draftText: "" };
      try {
        const [rawPending, draft] = await Promise.all([
          AsyncStorage.getItem(PENDING_KEY),
          AsyncStorage.getItem(DRAFT_KEY),
        ]);
        const pending = rawPending === null ? null : parsePending(rawPending);
        if (rawPending !== null && pending === null) {
          // Never overwrite or silently delete what we cannot read: keep a copy first.
          await AsyncStorage.setItem(`${PENDING_KEY}.corrupt.${Date.now()}`, rawPending);
          await AsyncStorage.removeItem(PENDING_KEY);
        }
        restored = restore(pending, draft);
      } catch (error) {
        logBackground(error);
      }
      if (cancelled) return;
      readyRef.current = true;
      setRestored(restored);
      setReady(true);
      if (restored.status === "QueuedOffline") await attemptInBackground();
    })();
    return () => {
      cancelled = true;
    };
  }, [attemptInBackground, setRestored]);

  // While Saved or queued: retry on reconnect, and every 15 s while the app is in the foreground.
  const waiting = state.status === "Saved" || state.status === "QueuedOffline";
  useEffect(() => {
    if (!waiting) return;

    // NetInfo reports the current state on subscribe; only a change to connected is a reconnect.
    let wasConnected: boolean | undefined;
    const unsubscribeNet = NetInfo.addEventListener((net) => {
      const connected = net.isConnected === true;
      const reconnected = wasConnected === false && connected;
      wasConnected = connected;
      if (reconnected) void attemptInBackground();
    });

    let timer: ReturnType<typeof setInterval> | undefined;
    const startTimer = () => {
      if (timer === undefined) {
        timer = setInterval(() => void attemptInBackground(), RETRY_INTERVAL_MS);
      }
    };
    const stopTimer = () => {
      clearInterval(timer);
      timer = undefined;
    };
    if (AppState.currentState === "active") startTimer();
    const appSub = AppState.addEventListener("change", (next) => {
      if (next === "active") {
        startTimer();
        void attemptInBackground();
      } else {
        stopTimer();
      }
    });

    return () => {
      unsubscribeNet();
      appSub.remove();
      stopTimer();
    };
  }, [waiting, attemptInBackground]);

  const send = useCallback(
    async (request: ReportCreateRequest) => {
      if (sendingRef.current || !readyRef.current) return;
      if (stateRef.current.status !== "Composing" || request.description.trim() === "") return;
      sendingRef.current = true;
      try {
        // Never overwrite a stored submission: if one is there, that one is the pending report.
        const existing = await AsyncStorage.getItem(PENDING_KEY);
        if (existing !== null) {
          const found = parsePending(existing);
          if (found !== null) setRestored(restore(found, null));
          else logBackground(new Error("stored pending submission is unreadable; not overwriting"));
          return;
        }
        const pending: PendingSubmission = {
          idempotencyKey: randomUUID(),
          request,
          savedAt: new Date().toISOString(),
          attempts: 0,
        };
        // Saved first, then sent: the write completes before anything touches the network.
        await AsyncStorage.setItem(PENDING_KEY, JSON.stringify(pending));
        apply({ type: "SEND", pending });
      } finally {
        sendingRef.current = false;
      }

      let connected = false;
      try {
        connected = (await NetInfo.fetch()).isConnected === true;
      } catch (error) {
        logBackground(error); // unknown counts as not connected; the retry machinery takes over
      }
      if (connected) await attempt();
      else apply({ type: "NOT_CONNECTED" });
    },
    [apply, attempt, setRestored],
  );

  const tryNow = useCallback(() => attemptInBackground(), [attemptInBackground]);

  const type = useCallback(
    async (draftText: string) => {
      if (stateRef.current.status !== "Composing") return;
      apply({ type: "TYPE", draftText });
      await AsyncStorage.setItem(DRAFT_KEY, draftText);
    },
    [apply],
  );

  const edit = useCallback(
    async (draftText: string) => {
      if (stateRef.current.status !== "Rejected") return;
      apply({ type: "EDIT", draftText });
      await AsyncStorage.setItem(DRAFT_KEY, draftText);
    },
    [apply],
  );

  const sendAnother = useCallback(() => apply({ type: "SEND_ANOTHER" }), [apply]);

  return { state, ready, send, tryNow, sendAnother, edit, type };
}
