import * as Location from "expo-location";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { MAX_FIX_ACCURACY_M, type Fix, type LocationChoice } from "./request";

/** The states of reporter-app design section 4.2. */
export type LocationState =
  "NotChosen" | "Asking" | "Locating" | "Attached" | "Denied" | "Unavailable" | "Elsewhere";

export type LocationEvent =
  "chooseHere" | "chooseElsewhere" | "granted" | "denied" | "located" | "failed";

export const LOCATE_TIMEOUT_MS = 10_000;
export const PERMISSION_TIMEOUT_MS = 10_000;

/**
 * Only the transitions drawn in section 4.2. Any other (state, event) pair leaves the state
 * unchanged: for example, choosing "Somewhere else" while Asking or Locating is ignored.
 */
const TRANSITIONS: Partial<Record<LocationState, Partial<Record<LocationEvent, LocationState>>>> = {
  NotChosen: { chooseHere: "Asking", chooseElsewhere: "Elsewhere" },
  Asking: { granted: "Locating", denied: "Denied" },
  Locating: { located: "Attached", failed: "Unavailable" },
  Denied: { granted: "Locating", chooseElsewhere: "Elsewhere" },
  Attached: { chooseElsewhere: "Elsewhere" },
  Unavailable: { chooseElsewhere: "Elsewhere" },
  Elsewhere: { chooseHere: "Asking" },
};

export function locationReducer(state: LocationState, event: LocationEvent): LocationState {
  return TRANSITIONS[state]?.[event] ?? state;
}

/** The Draft's `choice` for a location state. */
export function choiceOf(state: LocationState): LocationChoice {
  if (state === "NotChosen") return "NONE";
  return state === "Elsewhere" ? "ELSEWHERE" : "HERE";
}

/** A fix counts only with a real accuracy of at most MAX_FIX_ACCURACY_M; otherwise null. */
function toFix(position: Location.LocationObject): Fix | null {
  const { latitude, longitude, accuracy } = position.coords;
  if (typeof accuracy !== "number" || !Number.isFinite(accuracy)) return null;
  if (accuracy < 0 || accuracy > MAX_FIX_ACCURACY_M) return null;
  return { coords: { lat: latitude, lon: longitude }, accuracy };
}

export interface UseLocation {
  state: LocationState;
  /** Non-null only in Attached. */
  fix: Fix | null;
  choose: (choice: "HERE" | "ELSEWHERE") => void;
  /** Back from Settings: valid only in Denied. */
  retry: () => void;
}

/**
 * Section 4.2 over expo-location. Permission is requested only when "I'm there now" is chosen;
 * the position comes from getCurrentPositionAsync, never getLastKnownPositionAsync.
 */
export function useLocation(): UseLocation {
  const [state, setState] = useState<LocationState>("NotChosen");
  const [fix, setFix] = useState<Fix | null>(null);
  const stateRef = useRef<LocationState>("NotChosen");
  const requestId = useRef(0);

  const alive = useRef(false);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const checking = useRef(false);

  const apply = useCallback((event: LocationEvent): boolean => {
    if (!alive.current) return false;
    const next = locationReducer(stateRef.current, event);
    if (next === stateRef.current) return false;
    stateRef.current = next;
    setState(next);
    return true;
  }, []);

  /** The promise's value, or null when it has not settled within `ms`. Timers are cleaned up. */
  const within = useCallback(async <T>(promise: Promise<T>, ms: number): Promise<T | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), ms);
      timers.current.add(timer);
    });
    try {
      return await Promise.race([promise, timeout]);
    } finally {
      clearTimeout(timer);
      if (timer !== undefined) timers.current.delete(timer);
    }
  }, []);

  const locate = useCallback(async () => {
    const id = ++requestId.current;
    let found: Fix | null;
    try {
      const position = await within(
        Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
        LOCATE_TIMEOUT_MS,
      );
      found = position === null ? null : toFix(position);
    } catch {
      found = null;
    }
    if (id !== requestId.current || !alive.current) return;
    if (found !== null) setFix(found);
    apply(found !== null ? "located" : "failed");
  }, [apply, within]);

  const choose = useCallback(
    (choice: "HERE" | "ELSEWHERE") => {
      if (choice === "ELSEWHERE") {
        if (apply("chooseElsewhere")) setFix(null);
        return;
      }
      if (!apply("chooseHere")) return;
      void (async () => {
        let permitted: boolean;
        try {
          const answer = await within(
            Location.requestForegroundPermissionsAsync(),
            PERMISSION_TIMEOUT_MS,
          );
          permitted = answer !== null && answer.granted;
        } catch {
          // Section 4.2 draws no exit from Asking except granted or denied, so a rejected
          // request is Denied: the reporter can still name the place.
          permitted = false;
        }
        if (!apply(permitted ? "granted" : "denied") || !permitted) return;
        await locate();
      })();
    },
    [apply, locate, within],
  );

  const retry = useCallback(() => {
    if (stateRef.current !== "Denied" || checking.current) return;
    checking.current = true;
    void (async () => {
      try {
        const permission = await Location.getForegroundPermissionsAsync();
        // The reporter may have moved on while the check was pending.
        if (permission.granted && stateRef.current === "Denied" && apply("granted")) {
          await locate();
        }
      } catch {
        // Still Denied: the reporter can name the place instead.
      } finally {
        checking.current = false;
      }
    })();
  }, [apply, locate]);

  useEffect(() => {
    alive.current = true;
    const pending = timers.current;
    const ids = requestId;
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") retry();
    });
    return () => {
      alive.current = false;
      ids.current++;
      for (const timer of pending) clearTimeout(timer);
      pending.clear();
      subscription.remove();
    };
  }, [retry]);

  return { state, fix: state === "Attached" ? fix : null, choose, retry };
}
