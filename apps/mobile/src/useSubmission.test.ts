import AsyncStorage from "@react-native-async-storage/async-storage";
import NetInfo from "@react-native-community/netinfo";
import { act, renderHook, waitFor } from "@testing-library/react-native";
import { AppState } from "react-native";
import type { ReportCreateRequest } from "./api";
import type { PendingSubmission } from "./submission";
import { useSubmission } from "./useSubmission";

let mockUuidCounter = 0;
jest.mock("expo-crypto", () => ({
  randomUUID: jest.fn(
    () => `00000000-0000-4000-8000-${String(++mockUuidCounter).padStart(12, "0")}`,
  ),
}));

const PENDING = "gridlock.pending";
const DRAFT = "gridlock.draft";
const request: ReportCreateRequest = {
  description: "  Smoke over the rank ",
  coords: null,
  landmark: "Main St",
};
const ok = {
  report_id: "44444444-4444-4444-8444-444444444444",
  received_at: "2026-11-30T10:00:05Z",
};

// The libraries' official mocks are jest.fn objects; type them loosely for the tests.
const storage = AsyncStorage as unknown as {
  setItem: jest.Mock;
  getItem: jest.Mock;
  clear: jest.Mock;
};
const netinfo = NetInfo as unknown as { fetch: jest.Mock; addEventListener: jest.Mock };
const fetchMock = jest.fn();

type NetListener = (s: { isConnected: boolean | null }) => void;
let netListeners: NetListener[];
let appListeners: ((s: string) => void)[];
const emitNet = (isConnected: boolean) =>
  act(async () => netListeners.forEach((l) => l({ isConnected })));
const setAppState = (s: string) =>
  Object.defineProperty(AppState, "currentState", { value: s, configurable: true });
const emitApp = (s: string) => {
  setAppState(s);
  return act(async () => appListeners.forEach((l) => l(s)));
};
const advance = (ms: number) => act(async () => void (await jest.advanceTimersByTimeAsync(ms)));

const response = (status: number, body?: unknown) => ({ status, json: async () => body });
const headerOf = (call: number) => fetchMock.mock.calls[call][1].headers["Idempotency-Key"];
const stored = async (): Promise<PendingSubmission | null> => {
  const raw = await AsyncStorage.getItem(PENDING);
  return raw === null ? null : JSON.parse(raw);
};

async function mount() {
  const hook = await renderHook(() => useSubmission());
  await waitFor(() => expect(hook.result.current.ready).toBe(true));
  return hook;
}

beforeEach(async () => {
  jest.useRealTimers();
  jest.clearAllMocks();
  await AsyncStorage.clear();
  process.env.EXPO_PUBLIC_API_URL = "https://api.example.test";
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(response(202, ok));
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  netinfo.fetch.mockResolvedValue({ isConnected: true });
  netListeners = [];
  netinfo.addEventListener.mockImplementation((l: NetListener) => {
    netListeners.push(l);
    return () => void (netListeners = netListeners.filter((x) => x !== l));
  });
  appListeners = [];
  setAppState("active");
  jest.spyOn(AppState, "addEventListener").mockImplementation(((
    _t: string,
    l: (s: string) => void,
  ) => {
    appListeners.push(l);
    return { remove: () => void (appListeners = appListeners.filter((x) => x !== l)) };
  }) as never);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("send", () => {
  it("writes gridlock.pending to storage before the request leaves", async () => {
    let atFetch: PendingSubmission | null = null;
    fetchMock.mockImplementation(async () => {
      atFetch = await stored();
      return response(202, ok);
    });
    const { result } = await mount();
    await act(async () => result.current.send(request));

    expect(atFetch).not.toBeNull();
    expect(atFetch!.request).toEqual(request);
    const setOrder =
      storage.setItem.mock.invocationCallOrder[
        storage.setItem.mock.calls.findIndex((c) => c[0] === PENDING)
      ];
    expect(setOrder).toBeLessThan(fetchMock.mock.invocationCallOrder[0]);
  });

  it("202: removes pending and draft, and is Accepted with the server's id and time", async () => {
    const { result } = await mount();
    await act(async () => result.current.type("typing"));
    await act(async () => result.current.send(request));

    expect(result.current.state).toEqual({
      status: "Accepted",
      receipt: { ...ok, description: request.description },
    });
    expect(await AsyncStorage.getItem(PENDING)).toBeNull();
    expect(await AsyncStorage.getItem(DRAFT)).toBeNull();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.example.test/api/reports");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual(request);
  });

  it.each([400, 422])(
    "%i: Rejected, text kept, draft persisted, pending removed",
    async (status) => {
      fetchMock.mockResolvedValue(response(status));
      const { result } = await mount();
      await act(async () => result.current.send(request));

      expect(result.current.state).toEqual({ status: "Rejected", draftText: request.description });
      expect(await AsyncStorage.getItem(DRAFT)).toBe(request.description);
      expect(await AsyncStorage.getItem(PENDING)).toBeNull();
    },
  );

  it.each([
    ["500", () => fetchMock.mockResolvedValue(response(500))],
    ["503", () => fetchMock.mockResolvedValue(response(503))],
    [
      "a fetch rejection",
      () => fetchMock.mockRejectedValue(new TypeError("Network request failed")),
    ],
  ])("%s: QueuedOffline with pending kept", async (_n, arrange) => {
    arrange();
    const { result } = await mount();
    await act(async () => result.current.send(request));

    expect(result.current.state.status).toBe("QueuedOffline");
    expect((await stored())?.request).toEqual(request);
  });

  it("a request that hangs past 10 s is queued with pending kept", async () => {
    jest.useFakeTimers();
    fetchMock.mockImplementation(() => new Promise(() => {}));
    const { result } = await mount();
    await act(async () => void result.current.send(request));
    expect(result.current.state.status).toBe("Sending");
    await advance(10_000);
    expect(result.current.state.status).toBe("QueuedOffline");
    expect(await stored()).not.toBeNull();
  });

  it("makes no request when NetInfo says not connected, and queues", async () => {
    netinfo.fetch.mockResolvedValue({ isConnected: false });
    const { result } = await mount();
    await act(async () => result.current.send(request));

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.state.status).toBe("QueuedOffline");
    expect(await stored()).toMatchObject({ request, attempts: 0 });
  });

  it("ignores a blank description and writes nothing", async () => {
    const { result } = await mount();
    await act(async () =>
      result.current.send({ description: " \n ", coords: null, landmark: null }),
    );
    expect(await stored()).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.state.status).toBe("Composing");
  });

  it("does not overwrite a queued submission with a second send", async () => {
    netinfo.fetch.mockResolvedValue({ isConnected: false });
    const { result } = await mount();
    await act(async () => result.current.send(request));
    const first = await stored();
    await act(async () => result.current.send({ ...request, description: "another" }));
    expect(await stored()).toEqual(first);
  });
});

describe("idempotency key", () => {
  // ingest.md §4.3 accepts only the hyphenated 8-4-4-4-12 form, any case. expo-crypto's
  // randomUUID() gives that form (java.util.UUID#toString on Android, lowercase; iOS
  // UUID().uuidString, uppercase), so the app must send it exactly as minted: no braces, no
  // urn:uuid: prefix, no stripped hyphens, no case change.
  const HYPHENATED = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  it.each([
    ["lowercase, as Android mints it", "3f2b8c1e-9d4a-4e7b-8c2f-1a5d6e7f8091"],
    ["uppercase, as iOS mints it", "3F2B8C1E-9D4A-4E7B-8C2F-1A5D6E7F8091"],
  ])("is sent in the hyphenated form the server accepts (%s)", async (_label, minted) => {
    jest.requireMock("expo-crypto").randomUUID.mockReturnValueOnce(minted);
    fetchMock.mockResolvedValue(response(202, ok));
    const { result } = await mount();
    await act(async () => result.current.send(request));

    expect(headerOf(0)).toBe(minted);
    expect(headerOf(0)).toMatch(HYPHENATED);
  });

  it("is the same on the first attempt and on every retry", async () => {
    fetchMock.mockResolvedValue(response(503));
    const { result } = await mount();
    await act(async () => result.current.send(request));
    await act(async () => result.current.tryNow());
    await act(async () => result.current.tryNow());

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(headerOf(1)).toBe(headerOf(0));
    expect(headerOf(2)).toBe(headerOf(0));
    expect((await stored())?.idempotencyKey).toBe(headerOf(0));
  });

  it("survives an app restart: a re-mounted hook retries with the stored key", async () => {
    fetchMock.mockResolvedValue(response(503));
    const first = await mount();
    await act(async () => first.result.current.send(request));
    const key = headerOf(0);
    await first.unmount();

    fetchMock.mockClear();
    fetchMock.mockResolvedValue(response(202, ok));
    const second = await mount();
    await waitFor(() => expect(second.result.current.state.status).toBe("Accepted"));
    expect(headerOf(0)).toBe(key);
  });

  it("a new send after Rejected and edit gets a new key", async () => {
    fetchMock.mockResolvedValueOnce(response(422));
    const { result } = await mount();
    await act(async () => result.current.send(request));
    await act(async () => result.current.edit("fixed text"));
    await act(async () => result.current.send({ ...request, description: "fixed text" }));

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(headerOf(1)).not.toBe(headerOf(0));
  });

  it("persists the incremented attempts", async () => {
    fetchMock.mockResolvedValue(response(500));
    const { result } = await mount();
    await act(async () => result.current.send(request));
    expect((await stored())?.attempts).toBe(1);
    await act(async () => result.current.tryNow());
    expect((await stored())?.attempts).toBe(2);
  });
});

describe("retry", () => {
  it("launch with a stored pending is QueuedOffline and attempts immediately", async () => {
    const pending: PendingSubmission = {
      idempotencyKey: "55555555-5555-4555-8555-555555555555",
      request,
      savedAt: "2026-11-30T08:00:00.000Z",
      attempts: 4,
    };
    await AsyncStorage.setItem(PENDING, JSON.stringify(pending));
    fetchMock.mockResolvedValue(response(503));
    const { result } = await mount();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(headerOf(0)).toBe(pending.idempotencyKey);
    await waitFor(() => expect(result.current.state.status).toBe("QueuedOffline"));
  });

  it("launch with no pending restores the saved draft and sends nothing", async () => {
    await AsyncStorage.setItem(DRAFT, "half typed");
    const { result } = await mount();
    expect(result.current.state).toEqual({ status: "Composing", draftText: "half typed" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a NetInfo reconnect triggers a retry", async () => {
    netinfo.fetch.mockResolvedValue({ isConnected: false });
    const { result } = await mount();
    await act(async () => result.current.send(request));
    expect(fetchMock).not.toHaveBeenCalled();

    await emitNet(false);
    await emitNet(true);
    await waitFor(() => expect(result.current.state.status).toBe("Accepted"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("stays queued and keeps retrying; it never gives up", async () => {
    jest.useFakeTimers();
    fetchMock.mockResolvedValue(response(503));
    const { result } = await mount();
    await act(async () => result.current.send(request));
    for (let i = 0; i < 20; i++) await advance(15_000);
    expect(fetchMock).toHaveBeenCalledTimes(21);
    expect(result.current.state.status).toBe("QueuedOffline");
  });

  it("tryNow retries a queued submission", async () => {
    netinfo.fetch.mockResolvedValue({ isConnected: false });
    const { result } = await mount();
    await act(async () => result.current.send(request));
    await act(async () => result.current.tryNow());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.state.status).toBe("Accepted");
  });

  it("runs one attempt at a time", async () => {
    let release!: () => void;
    fetchMock.mockImplementation(() => new Promise((r) => (release = () => r(response(202, ok)))));
    netinfo.fetch.mockResolvedValue({ isConnected: false });
    const { result } = await mount();
    await act(async () => result.current.send(request));
    await act(async () => void result.current.tryNow());
    await act(async () => void result.current.tryNow());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => release());
    expect(result.current.state.status).toBe("Accepted");
  });

  describe("every 15 s in the foreground", () => {
    beforeEach(() => jest.useFakeTimers());

    async function queued() {
      netinfo.fetch.mockResolvedValue({ isConnected: false });
      const hook = await mount();
      await act(async () => hook.result.current.send(request));
      return hook;
    }

    it("retries while the app is active", async () => {
      await queued();
      await advance(14_999);
      expect(fetchMock).not.toHaveBeenCalled();
      await advance(1);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("does not retry while the app is in the background, and resumes on return", async () => {
      fetchMock.mockResolvedValue(response(503));
      await queued();
      await emitApp("background");
      await advance(60_000);
      expect(fetchMock).not.toHaveBeenCalled();

      await emitApp("active");
      fetchMock.mockClear();
      await advance(15_000);
      expect(fetchMock).toHaveBeenCalled();
    });

    it("stops the timer and listeners when the hook unmounts", async () => {
      const { unmount } = await queued();
      await unmount();
      await advance(60_000);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(netListeners).toHaveLength(0);
      expect(appListeners).toHaveLength(0);
    });
  });
});

describe("compose", () => {
  it("type persists the draft", async () => {
    const { result } = await mount();
    await act(async () => result.current.type("abc"));
    expect(result.current.state).toEqual({ status: "Composing", draftText: "abc" });
    expect(await AsyncStorage.getItem(DRAFT)).toBe("abc");
  });

  it("sendAnother after Accepted gives an empty draft", async () => {
    const { result } = await mount();
    await act(async () => result.current.send(request));
    await act(async () => result.current.sendAnother());
    expect(result.current.state).toEqual({ status: "Composing", draftText: "" });
  });

  it("edit after Rejected keeps the text in Composing and in storage", async () => {
    fetchMock.mockResolvedValue(response(400));
    const { result } = await mount();
    await act(async () => result.current.send(request));
    await act(async () => result.current.edit("changed"));
    expect(result.current.state).toEqual({ status: "Composing", draftText: "changed" });
    expect(await AsyncStorage.getItem(DRAFT)).toBe("changed");
  });
});

describe("misconfiguration", () => {
  it("a missing EXPO_PUBLIC_API_URL fails loudly, makes no request, keeps the report queued", async () => {
    delete process.env.EXPO_PUBLIC_API_URL;
    const { result } = await mount();
    let error: unknown;
    await act(async () => {
      await result.current.send(request).catch((e: unknown) => void (error = e));
    });
    expect(String(error)).toMatch(/EXPO_PUBLIC_API_URL/);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await stored()).not.toBeNull();
    expect(result.current.state.status).toBe("QueuedOffline");
  });
});

const validPending = (key: string, description = "Smoke"): PendingSubmission => ({
  idempotencyKey: key,
  request: { description, coords: null, landmark: null },
  savedAt: "2026-11-30T08:00:00.000Z",
  attempts: 0,
});
const KEY_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const KEY_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

describe("review fixes", () => {
  describe("a corrupt stored pending is never overwritten or deleted (1)", () => {
    const bad: [string, string][] = [
      ["not JSON", "{not json"],
      ["a wrong shape", JSON.stringify({ idempotencyKey: 1, request: {} })],
      [
        "bad coords",
        JSON.stringify({
          ...validPending(KEY_A),
          request: { description: "x", coords: { lat: "1", lon: 2 }, landmark: null },
        }),
      ],
      ["a non-numeric attempts", JSON.stringify({ ...validPending(KEY_A), attempts: "3" })],
    ];

    it.each(bad)(
      "%s: copied aside, removed after the copy, starts in Composing",
      async (_n, raw) => {
        await AsyncStorage.setItem(PENDING, raw);
        const { result } = await mount();
        expect(result.current.state.status).toBe("Composing");
        expect(fetchMock).not.toHaveBeenCalled();
        expect(await AsyncStorage.getItem(PENDING)).toBeNull();
        const keys = (await AsyncStorage.getAllKeys()).filter((k) =>
          k.startsWith("gridlock.pending.corrupt."),
        );
        expect(keys).toHaveLength(1);
        expect(await AsyncStorage.getItem(keys[0])).toBe(raw);
      },
    );

    it("keeps the pending when the copy fails", async () => {
      await AsyncStorage.setItem(PENDING, "{not json");
      const real = storage.setItem.getMockImplementation()!;
      storage.setItem.mockImplementation(async (k: string, v: string) => {
        if (k.startsWith("gridlock.pending.corrupt.")) throw new Error("disk full");
        return real(k, v);
      });
      const { result } = await mount();
      expect(result.current.ready).toBe(true);
      expect(await AsyncStorage.getItem(PENDING)).toBe("{not json");
      storage.setItem.mockImplementation(real);
    });

    it("is ready even when reading storage throws", async () => {
      storage.getItem.mockRejectedValueOnce(new Error("storage unavailable"));
      const { result } = await mount();
      expect(result.current.ready).toBe(true);
      expect(result.current.state.status).toBe("Composing");
    });
  });

  describe("double send (2)", () => {
    it("two sends in the same tick make one key, one pending write and at most one fetch", async () => {
      const { result } = await mount();
      await act(async () => {
        void result.current.send(request);
        void result.current.send(request);
      });
      const pendingWrites = storage.setItem.mock.calls.filter(
        (c) => c[0] === PENDING && JSON.parse(c[1]).attempts === 0,
      );
      expect(pendingWrites).toHaveLength(1);
      expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(1);
      const { randomUUID } = jest.requireMock("expo-crypto");
      expect(randomUUID).toHaveBeenCalledTimes(1);
    });

    it("does not overwrite a pending that appeared in storage; restores it as queued", async () => {
      const { result } = await mount();
      const other = validPending(KEY_B, "older report");
      await AsyncStorage.setItem(PENDING, JSON.stringify(other));
      await act(async () => result.current.send(request));
      expect(await stored()).toEqual(other);
      expect(result.current.state).toEqual({ status: "QueuedOffline", pending: other });
    });
  });

  describe("a stale attempt cannot delete a newer report (3)", () => {
    it("leaves a different pending in storage when its late 202 arrives", async () => {
      let release!: () => void;
      fetchMock.mockImplementationOnce(
        () => new Promise((r) => (release = () => r(response(202, ok)))),
      );
      await AsyncStorage.setItem(PENDING, JSON.stringify(validPending(KEY_A)));
      const first = await mount();
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      await first.unmount();

      const r2 = validPending(KEY_B, "report two");
      await AsyncStorage.setItem(PENDING, JSON.stringify(r2));
      await act(async () => release());
      expect(await stored()).toEqual(r2);
    });

    it("a remounted hook does not run a second concurrent attempt for the same key", async () => {
      let release!: () => void;
      fetchMock.mockImplementationOnce(
        () => new Promise((r) => (release = () => r(response(202, ok)))),
      );
      await AsyncStorage.setItem(PENDING, JSON.stringify(validPending(KEY_A)));
      const first = await mount();
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      await first.unmount();
      await mount();
      await act(async () => {});
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await act(async () => release());
    });
  });

  describe("Saved cannot get stuck (4)", () => {
    it("NetInfo.fetch rejecting queues the report without a request", async () => {
      netinfo.fetch.mockRejectedValue(new Error("no native module"));
      const { result } = await mount();
      await act(async () => result.current.send(request));
      expect(result.current.state.status).toBe("QueuedOffline");
      expect(fetchMock).not.toHaveBeenCalled();
      expect(await stored()).not.toBeNull();
    });

    it("a reconnect moves a Saved submission on", async () => {
      netinfo.fetch.mockReturnValue(new Promise(() => {}));
      const { result } = await mount();
      await act(async () => void result.current.send(request));
      expect(result.current.state.status).toBe("Saved");
      await emitNet(false);
      await emitNet(true);
      await waitFor(() => expect(result.current.state.status).toBe("Accepted"));
    });

    it("the 15 s timer moves a Saved submission on", async () => {
      jest.useFakeTimers();
      netinfo.fetch.mockReturnValue(new Promise(() => {}));
      const { result } = await mount();
      await act(async () => void result.current.send(request));
      expect(result.current.state.status).toBe("Saved");
      await advance(15_000);
      expect(result.current.state.status).toBe("Accepted");
    });
  });

  describe("background retries never reject unhandled (5)", () => {
    let errorSpy: jest.SpyInstance;
    beforeEach(() => {
      errorSpy = jest.spyOn(console, "error").mockImplementation(() => {});
    });

    it("the launch attempt logs a missing EXPO_PUBLIC_API_URL instead of throwing", async () => {
      delete process.env.EXPO_PUBLIC_API_URL;
      await AsyncStorage.setItem(PENDING, JSON.stringify(validPending(KEY_A)));
      const { result } = await mount();
      await waitFor(() => expect(errorSpy).toHaveBeenCalled());
      expect(String(errorSpy.mock.calls[0].join(" "))).toMatch(/EXPO_PUBLIC_API_URL/);
      expect(result.current.state.status).toBe("QueuedOffline");
      expect(await stored()).not.toBeNull();
    });

    it("the timer logs instead of throwing", async () => {
      jest.useFakeTimers();
      netinfo.fetch.mockResolvedValue({ isConnected: false });
      const { result } = await mount();
      await act(async () => result.current.send(request));
      delete process.env.EXPO_PUBLIC_API_URL;
      await advance(15_000);
      expect(String(errorSpy.mock.calls.flat().join(" "))).toMatch(/EXPO_PUBLIC_API_URL/);
    });

    it("tryNow resolves rather than rejecting", async () => {
      netinfo.fetch.mockResolvedValue({ isConnected: false });
      const { result } = await mount();
      await act(async () => result.current.send(request));
      delete process.env.EXPO_PUBLIC_API_URL;
      await act(async () => {
        await expect(result.current.tryNow()).resolves.toBeUndefined();
      });
    });
  });

  describe("persisting the attempt count is best-effort (6)", () => {
    it("still makes the request when that write throws", async () => {
      await AsyncStorage.setItem(PENDING, JSON.stringify(validPending(KEY_A)));
      storage.setItem.mockRejectedValueOnce(new Error("disk full"));
      const { result } = await mount();
      await waitFor(() => expect(result.current.state.status).toBe("Accepted"));
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });
});
