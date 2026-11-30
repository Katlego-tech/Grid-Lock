import { AppState } from "react-native";
import * as Location from "expo-location";
import { act, renderHook } from "@testing-library/react-native";
import {
  choiceOf,
  locationReducer,
  useLocation,
  type LocationEvent,
  type LocationState,
} from "./useLocation";

jest.mock("expo-location", () => ({
  Accuracy: { Balanced: 3 },
  requestForegroundPermissionsAsync: jest.fn(),
  getForegroundPermissionsAsync: jest.fn(),
  getCurrentPositionAsync: jest.fn(),
  getLastKnownPositionAsync: jest.fn(),
  hasServicesEnabledAsync: jest.fn(),
}));

const request = jest.mocked(Location.requestForegroundPermissionsAsync);
const check = jest.mocked(Location.getForegroundPermissionsAsync);
const current = jest.mocked(Location.getCurrentPositionAsync);
const lastKnown = jest.mocked(Location.getLastKnownPositionAsync);

const granted = { granted: true } as Location.LocationPermissionResponse;
const refused = { granted: false } as Location.LocationPermissionResponse;

function position(accuracy: number | null, latitude = -26.2, longitude = 28.04) {
  return { coords: { latitude, longitude, accuracy } } as Location.LocationObject;
}

beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(AppState, "addEventListener").mockReturnValue({ remove: jest.fn() });
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

const STATES: LocationState[] = [
  "NotChosen",
  "Asking",
  "Locating",
  "Attached",
  "Denied",
  "Unavailable",
  "Elsewhere",
];
const EVENTS: LocationEvent[] = [
  "chooseHere",
  "chooseElsewhere",
  "granted",
  "denied",
  "located",
  "failed",
];

// Every transition drawn in reporter-app.md section 4.2, and nothing else.
const DRAWN: Record<string, LocationState> = {
  "NotChosen chooseHere": "Asking",
  "NotChosen chooseElsewhere": "Elsewhere",
  "Asking granted": "Locating",
  "Asking denied": "Denied",
  "Locating located": "Attached",
  "Locating failed": "Unavailable",
  "Denied granted": "Locating",
  "Attached chooseElsewhere": "Elsewhere",
  "Denied chooseElsewhere": "Elsewhere",
  "Unavailable chooseElsewhere": "Elsewhere",
  "Elsewhere chooseHere": "Asking",
};

describe("locationReducer", () => {
  for (const state of STATES) {
    for (const event of EVENTS) {
      const next = DRAWN[`${state} ${event}`];
      it(`${state} + ${event} -> ${next ?? "unchanged (not drawn)"}`, () => {
        expect(locationReducer(state, event)).toBe(next ?? state);
      });
    }
  }
  it("draws exactly 11 transitions", () => {
    expect(Object.keys(DRAWN)).toHaveLength(11);
  });
});

describe("choiceOf", () => {
  it.each([
    ["NotChosen", "NONE"],
    ["Asking", "HERE"],
    ["Locating", "HERE"],
    ["Attached", "HERE"],
    ["Denied", "HERE"],
    ["Unavailable", "HERE"],
    ["Elsewhere", "ELSEWHERE"],
  ] as const)("%s -> %s", (state, choice) => {
    expect(choiceOf(state)).toBe(choice);
  });
});

describe("useLocation", () => {
  it("calls no location API when it mounts, and starts NotChosen with no fix", async () => {
    const { result } = await renderHook(() => useLocation());
    expect(result.current.state).toBe("NotChosen");
    expect(result.current.fix).toBeNull();
    for (const fn of [
      request,
      check,
      current,
      lastKnown,
      jest.mocked(Location.hasServicesEnabledAsync),
    ]) {
      expect(fn).not.toHaveBeenCalled();
    }
  });

  it("choosing HERE asks for permission, then locates with Balanced accuracy and attaches", async () => {
    request.mockResolvedValue(granted);
    current.mockResolvedValue(position(12));
    const { result } = await renderHook(() => useLocation());
    await act(async () => {
      result.current.choose("HERE");
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(current).toHaveBeenCalledWith({ accuracy: Location.Accuracy.Balanced });
    expect(result.current.state).toBe("Attached");
    expect(result.current.fix).toEqual({ coords: { lat: -26.2, lon: 28.04 }, accuracy: 12 });
    expect(lastKnown).not.toHaveBeenCalled();
  });

  it("shows Asking, then Locating while the fix is pending", async () => {
    let askDone: (r: Location.LocationPermissionResponse) => void = () => {};
    request.mockReturnValue(new Promise((res) => (askDone = res)));
    current.mockReturnValue(new Promise(() => {}));
    const { result } = await renderHook(() => useLocation());
    await act(async () => {
      result.current.choose("HERE");
    });
    expect(result.current.state).toBe("Asking");
    await act(async () => askDone(granted));
    expect(result.current.state).toBe("Locating");
    expect(result.current.fix).toBeNull();
  });

  it("denied permission leads to Denied and never asks for a position", async () => {
    request.mockResolvedValue(refused);
    const { result } = await renderHook(() => useLocation());
    await act(async () => {
      result.current.choose("HERE");
    });
    expect(result.current.state).toBe("Denied");
    expect(result.current.fix).toBeNull();
    expect(current).not.toHaveBeenCalled();
    expect(lastKnown).not.toHaveBeenCalled();
  });

  it("accuracy exactly 100 m attaches; 101 m is Unavailable", async () => {
    request.mockResolvedValue(granted);
    current.mockResolvedValueOnce(position(100));
    const a = await renderHook(() => useLocation());
    await act(async () => {
      a.result.current.choose("HERE");
    });
    expect(a.result.current.state).toBe("Attached");

    current.mockResolvedValueOnce(position(101));
    const b = await renderHook(() => useLocation());
    await act(async () => {
      b.result.current.choose("HERE");
    });
    expect(b.result.current.state).toBe("Unavailable");
    expect(b.result.current.fix).toBeNull();
    expect(lastKnown).not.toHaveBeenCalled();
  });

  it.each([150, null, -1, Number.NaN])("accuracy %s is Unavailable", async (accuracy) => {
    request.mockResolvedValue(granted);
    current.mockResolvedValue(position(accuracy));
    const { result } = await renderHook(() => useLocation());
    await act(async () => {
      result.current.choose("HERE");
    });
    expect(result.current.state).toBe("Unavailable");
    expect(result.current.fix).toBeNull();
  });

  it("an error, such as location services being off, is Unavailable", async () => {
    request.mockResolvedValue(granted);
    current.mockRejectedValue(new Error("Location services are disabled"));
    const { result } = await renderHook(() => useLocation());
    await act(async () => {
      result.current.choose("HERE");
    });
    expect(result.current.state).toBe("Unavailable");
    expect(lastKnown).not.toHaveBeenCalled();
  });

  it("a failed permission request is Denied, not a guess", async () => {
    request.mockRejectedValue(new Error("boom"));
    const { result } = await renderHook(() => useLocation());
    await act(async () => {
      result.current.choose("HERE");
    });
    expect(result.current.state).toBe("Denied");
  });

  it("10 s without a fix is Unavailable, and a late fix is discarded", async () => {
    jest.useFakeTimers();
    request.mockResolvedValue(granted);
    let late: (p: Location.LocationObject) => void = () => {};
    current.mockReturnValue(new Promise((res) => (late = res)));
    const { result } = await renderHook(() => useLocation());
    await act(async () => {
      result.current.choose("HERE");
    });
    expect(result.current.state).toBe("Locating");
    await act(async () => {
      jest.advanceTimersByTime(9_999);
    });
    expect(result.current.state).toBe("Locating");
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(result.current.state).toBe("Unavailable");
    await act(async () => late(position(5)));
    expect(result.current.state).toBe("Unavailable");
    expect(result.current.fix).toBeNull();
  });

  it("unmounting mid-locate clears the 10 s timer and ignores a late fix", async () => {
    jest.useFakeTimers();
    request.mockResolvedValue(granted);
    let late: (p: Location.LocationObject) => void = () => {};
    current.mockReturnValue(new Promise((res) => (late = res)));
    const { result, unmount } = await renderHook(() => useLocation());
    const set = jest.spyOn(globalThis, "setTimeout");
    const clear = jest.spyOn(globalThis, "clearTimeout");
    await act(async () => {
      result.current.choose("HERE");
    });
    expect(result.current.state).toBe("Locating");
    const tenSeconds = set.mock.results[set.mock.calls.findLastIndex(([, ms]) => ms === 10_000)];
    expect(tenSeconds).toBeDefined();
    expect(clear).not.toHaveBeenCalledWith(tenSeconds?.value);
    await unmount();
    expect(clear).toHaveBeenCalledWith(tenSeconds?.value);
    await act(async () => late(position(5)));
    expect(result.current.fix).toBeNull();
  });

  it("unmounting while Asking ignores the permission answer", async () => {
    let answer: (r: Location.LocationPermissionResponse) => void = () => {};
    request.mockReturnValue(new Promise((res) => (answer = res)));
    const { result, unmount } = await renderHook(() => useLocation());
    await act(async () => {
      result.current.choose("HERE");
    });
    await unmount();
    await act(async () => answer(granted));
    expect(current).not.toHaveBeenCalled();
  });

  it("no answer to the permission request within 10 s is Denied", async () => {
    jest.useFakeTimers();
    let answer: (r: Location.LocationPermissionResponse) => void = () => {};
    request.mockReturnValue(new Promise((res) => (answer = res)));
    const { result } = await renderHook(() => useLocation());
    await act(async () => {
      result.current.choose("HERE");
    });
    await act(async () => {
      jest.advanceTimersByTime(9_999);
    });
    expect(result.current.state).toBe("Asking");
    await act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(result.current.state).toBe("Denied");
    await act(async () => answer(granted));
    expect(result.current.state).toBe("Denied");
    expect(current).not.toHaveBeenCalled();
  });

  it("choosing Somewhere else while Locating is ignored", async () => {
    request.mockResolvedValue(granted);
    current.mockReturnValue(new Promise(() => {}));
    const { result } = await renderHook(() => useLocation());
    await act(async () => {
      result.current.choose("HERE");
    });
    await act(async () => {
      result.current.choose("ELSEWHERE");
    });
    expect(result.current.state).toBe("Locating");
  });

  it("choosing HERE again from Attached, Denied or Unavailable is a no-op", async () => {
    request.mockResolvedValue(refused);
    const { result } = await renderHook(() => useLocation());
    await act(async () => {
      result.current.choose("HERE");
    });
    await act(async () => {
      result.current.choose("HERE");
    });
    expect(result.current.state).toBe("Denied");
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("choosing Somewhere else drops an attached fix", async () => {
    request.mockResolvedValue(granted);
    current.mockResolvedValue(position(10));
    const { result } = await renderHook(() => useLocation());
    await act(async () => {
      result.current.choose("HERE");
    });
    expect(result.current.fix).not.toBeNull();
    await act(async () => {
      result.current.choose("ELSEWHERE");
    });
    expect(result.current.state).toBe("Elsewhere");
    expect(result.current.fix).toBeNull();
  });

  it("from Elsewhere, choosing HERE asks again", async () => {
    request.mockResolvedValue(granted);
    current.mockResolvedValue(position(10));
    const { result } = await renderHook(() => useLocation());
    await act(async () => {
      result.current.choose("ELSEWHERE");
    });
    expect(request).not.toHaveBeenCalled();
    await act(async () => {
      result.current.choose("HERE");
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(result.current.state).toBe("Attached");
  });

  describe("retry (back from Settings)", () => {
    async function denied() {
      request.mockResolvedValue(refused);
      const hook = await renderHook(() => useLocation());
      await act(async () => {
        hook.result.current.choose("HERE");
      });
      request.mockClear();
      return hook;
    }

    it("from Denied, now granted, checks (not requests) and locates", async () => {
      const { result } = await denied();
      check.mockResolvedValue(granted);
      current.mockResolvedValue(position(20));
      await act(async () => {
        result.current.retry();
      });
      expect(check).toHaveBeenCalledTimes(1);
      expect(request).not.toHaveBeenCalled();
      expect(result.current.state).toBe("Attached");
    });

    it("from Denied, still refused, stays Denied", async () => {
      const { result } = await denied();
      check.mockResolvedValue(refused);
      await act(async () => {
        result.current.retry();
      });
      expect(result.current.state).toBe("Denied");
      expect(current).not.toHaveBeenCalled();
    });

    it("anywhere else it does nothing", async () => {
      const { result } = await renderHook(() => useLocation());
      await act(async () => {
        result.current.retry();
      });
      expect(check).not.toHaveBeenCalled();
      expect(result.current.state).toBe("NotChosen");
    });

    it("a rejected permission check leaves Denied, without a crash", async () => {
      const { result } = await denied();
      check.mockRejectedValue(new Error("boom"));
      await act(async () => {
        result.current.retry();
      });
      expect(result.current.state).toBe("Denied");
      expect(current).not.toHaveBeenCalled();
    });

    it("a retry that resolves after the reporter moved on does nothing", async () => {
      const { result } = await denied();
      let answer: (r: Location.LocationPermissionResponse) => void = () => {};
      check.mockReturnValue(new Promise((res) => (answer = res)));
      await act(async () => {
        result.current.retry();
      });
      await act(async () => {
        result.current.choose("ELSEWHERE");
      });
      request.mockResolvedValue(granted);
      current.mockReturnValue(new Promise(() => {}));
      await act(async () => {
        result.current.choose("HERE");
      });
      expect(result.current.state).toBe("Locating");
      expect(request).toHaveBeenCalledTimes(1);
      expect(current).toHaveBeenCalledTimes(1);
      await act(async () => answer(granted));
      expect(current).toHaveBeenCalledTimes(1);
      expect(result.current.state).toBe("Locating");
    });

    it.each(["Elsewhere", "Asking"])("is a no-op in %s", async (where) => {
      const { result } = await renderHook(() => useLocation());
      request.mockReturnValue(new Promise(() => {}));
      await act(async () => {
        result.current.choose(where === "Elsewhere" ? "ELSEWHERE" : "HERE");
      });
      await act(async () => {
        result.current.retry();
      });
      expect(check).not.toHaveBeenCalled();
      expect(result.current.state).toBe(where);
    });

    it("two AppState active events in a row make one check at a time", async () => {
      let listener: (s: string) => void = () => {};
      jest.spyOn(AppState, "addEventListener").mockImplementation((_t, l) => {
        listener = l as (s: string) => void;
        return { remove: jest.fn() };
      });
      const { result } = await denied();
      let answer: (r: Location.LocationPermissionResponse) => void = () => {};
      check.mockReturnValue(new Promise((res) => (answer = res)));
      current.mockResolvedValue(position(20));
      await act(async () => listener("active"));
      await act(async () => listener("active"));
      expect(check).toHaveBeenCalledTimes(1);
      await act(async () => answer(granted));
      expect(current).toHaveBeenCalledTimes(1);
      expect(result.current.state).toBe("Attached");
    });

    it("returning to the app (AppState active) while Denied re-checks", async () => {
      let listener: (s: string) => void = () => {};
      const remove = jest.fn();
      jest.spyOn(AppState, "addEventListener").mockImplementation((_t, l) => {
        listener = l as (s: string) => void;
        return { remove };
      });
      const { result, unmount } = await denied();
      check.mockResolvedValue(granted);
      current.mockResolvedValue(position(20));
      await act(async () => listener("background"));
      expect(check).not.toHaveBeenCalled();
      await act(async () => listener("active"));
      expect(check).toHaveBeenCalledTimes(1);
      expect(result.current.state).toBe("Attached");
      await unmount();
      expect(remove).toHaveBeenCalled();
    });

    it("returning to the app when not Denied does not check", async () => {
      let listener: (s: string) => void = () => {};
      jest.spyOn(AppState, "addEventListener").mockImplementation((_t, l) => {
        listener = l as (s: string) => void;
        return { remove: jest.fn() };
      });
      await renderHook(() => useLocation());
      await act(async () => listener("active"));
      expect(check).not.toHaveBeenCalled();
    });
  });
});
