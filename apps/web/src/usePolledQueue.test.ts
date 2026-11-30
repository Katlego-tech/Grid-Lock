import type { QueueItem } from "@gridlock/contracts";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type QueueSnapshot, useNow, usePolledQueue } from "./usePolledQueue";

const ACTIVE_URL = "/api/queue?state=active&limit=200";
const REVIEW_URL = "/api/queue?state=needs_review&limit=200";
const START = new Date(2026, 10, 30, 21, 48, 0).getTime();

function item(overrides: Partial<QueueItem> = {}): QueueItem {
  return {
    report_id: "r-1",
    incident_id: null,
    tier: "ADVISORY",
    reason: "a reason",
    corroboration_count: 1,
    grid_cell: "89bcc3cc96bffff",
    location_confidence: "EXACT",
    state: "TRIAGED",
    received_at: "2026-11-30T10:00:00Z",
    description: "a description",
    failure_reason: null,
    ...overrides,
  };
}

function reviewItem(overrides: Partial<QueueItem> = {}): QueueItem {
  return item({
    tier: null,
    reason: null,
    state: "NEEDS_REVIEW",
    failure_reason: "model timed out",
    ...overrides,
  });
}

const ACTIVE_1 = [item({ report_id: "a-1" })];
const REVIEW_1 = [reviewItem({ report_id: "n-1" })];
const ACTIVE_2 = [item({ report_id: "a-2" }), item({ report_id: "a-3" })];
const REVIEW_2 = [reviewItem({ report_id: "n-2" })];

/** Only what the hook may rely on: `ok` and `json()`. */
function reply(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  } as Response;
}

function abortError(): DOMException {
  return new DOMException("The operation was aborted.", "AbortError");
}

/** A request that never answers but, like a real fetch, rejects when its signal aborts. */
function hang(signal: AbortSignal | null | undefined): Promise<Response> {
  return new Promise<Response>((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(abortError()));
  });
}

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;
const fetchMock = vi.fn<Fetch>();

function lists(active: QueueItem[], review: QueueItem[]): Fetch {
  return (url) => Promise.resolve(reply({ items: url === ACTIVE_URL ? active : review }));
}

function urlsOf(calls: unknown[][]): string[] {
  return calls.map((call) => String(call[0]));
}

function signalOf(callIndex: number): AbortSignal {
  const signal = fetchMock.mock.calls[callIndex]?.[1]?.signal;
  if (!signal) throw new Error(`call ${callIndex} carried no signal`);
  return signal;
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function mount() {
  const rendered = renderHook(() => usePolledQueue());
  await advance(0);
  return rendered;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("usePolledQueue: the request", () => {
  it("starts connecting with nothing to show", () => {
    fetchMock.mockImplementation(() => hang(undefined));
    const { result } = renderHook(() => usePolledQueue());
    expect(result.current.connection).toBe("connecting");
    expect(result.current.snapshot).toBeNull();
    expect(result.current.lastSuccessAt).toBeNull();
  });

  it("asks for exactly the active and needs_review lists, both at once, on mount", () => {
    fetchMock.mockImplementation(() => hang(undefined));
    renderHook(() => usePolledQueue());
    expect(urlsOf(fetchMock.mock.calls)).toEqual([ACTIVE_URL, REVIEW_URL]);
  });

  it("goes live on the first success with both lists and the time of that success", async () => {
    fetchMock.mockImplementation(lists(ACTIVE_1, REVIEW_1));
    const { result } = await mount();
    expect(result.current.connection).toBe("live");
    expect(result.current.snapshot).toEqual({ active: ACTIVE_1, review: REVIEW_1 });
    expect(result.current.lastSuccessAt).toEqual(new Date(START));
  });
});

describe("usePolledQueue: cadence", () => {
  it("polls again exactly 2 s after both requests settle", async () => {
    fetchMock.mockImplementation(lists(ACTIVE_1, REVIEW_1));
    await mount();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await advance(1999);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(urlsOf(fetchMock.mock.calls.slice(2))).toEqual([ACTIVE_URL, REVIEW_URL]);
  });

  it("never overlaps: a slow answer holds the next poll back until 2 s after it settles", async () => {
    fetchMock.mockImplementation(
      (url) =>
        new Promise<Response>((resolve) => {
          setTimeout(
            () => resolve(reply({ items: url === ACTIVE_URL ? ACTIVE_1 : REVIEW_1 })),
            3500,
          );
        }),
    );
    renderHook(() => usePolledQueue());
    await advance(3499);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await advance(1); // settles at 3.5 s
    await advance(1999);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await advance(1); // 2 s after the settle
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("waits for the slower of the two requests before it counts the poll as settled", async () => {
    fetchMock.mockImplementation(
      (url) =>
        new Promise<Response>((resolve) => {
          const delay = url === ACTIVE_URL ? 100 : 3000;
          setTimeout(
            () => resolve(reply({ items: url === ACTIVE_URL ? ACTIVE_1 : REVIEW_1 })),
            delay,
          );
        }),
    );
    const { result } = renderHook(() => usePolledQueue());
    await advance(2999);
    expect(result.current.snapshot).toBeNull();
    await advance(1);
    expect(result.current.snapshot).toEqual({ active: ACTIVE_1, review: REVIEW_1 });
    await advance(1999);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});

describe("usePolledQueue: connection states", () => {
  it("Connecting goes to Offline on the first failure, with no snapshot", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const { result } = await mount();
    expect(result.current.connection).toBe("offline");
    expect(result.current.snapshot).toBeNull();
    expect(result.current.lastSuccessAt).toBeNull();
  });

  it("Live goes to Stale on one failure, then Offline on the second, never Live to Offline", async () => {
    const seen: string[] = [];
    fetchMock.mockImplementation(lists(ACTIVE_1, REVIEW_1));
    const { result } = renderHook(() => {
      const polled = usePolledQueue();
      seen.push(polled.connection);
      return polled;
    });
    await advance(0);
    expect(result.current.connection).toBe("live");

    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await advance(2000);
    expect(result.current.connection).toBe("stale");

    await advance(2000);
    expect(result.current.connection).toBe("offline");
    expect(seen.filter((state, i) => state !== seen[i - 1])).toEqual([
      "connecting",
      "live",
      "stale",
      "offline",
    ]);
  });

  it("Stale goes back to Live when a poll succeeds", async () => {
    fetchMock.mockImplementation(lists(ACTIVE_1, REVIEW_1));
    const { result } = await mount();
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await advance(2000);
    expect(result.current.connection).toBe("stale");

    fetchMock.mockImplementation(lists(ACTIVE_2, REVIEW_2));
    await advance(2000);
    expect(result.current.connection).toBe("live");
    expect(result.current.lastSuccessAt).toEqual(new Date(START + 4000));
  });

  it("Offline goes back to Live on a success, which replaces the snapshot", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const { result } = await mount();
    expect(result.current.connection).toBe("offline");

    fetchMock.mockImplementation(lists(ACTIVE_2, REVIEW_2));
    await advance(2000);
    expect(result.current.connection).toBe("live");
    expect(result.current.snapshot).toEqual({ active: ACTIVE_2, review: REVIEW_2 });
  });

  it("a request that hangs reaches Stale at 7 s and Offline at 10 s after the last success", async () => {
    fetchMock.mockImplementationOnce(lists(ACTIVE_1, REVIEW_1));
    fetchMock.mockImplementationOnce(lists(ACTIVE_1, REVIEW_1));
    fetchMock.mockImplementation((_url, init) => hang(init?.signal));
    const { result } = await mount();
    expect(result.current.connection).toBe("live");

    await advance(6999); // the second poll began at 2 s and times out at 7 s
    expect(result.current.connection).toBe("live");
    await advance(1);
    expect(result.current.connection).toBe("stale");
    await advance(2999);
    expect(result.current.connection).toBe("stale");
    await advance(1);
    expect(result.current.connection).toBe("offline");
    expect(result.current.snapshot).toEqual({ active: ACTIVE_1, review: REVIEW_1 });
  });

  it("keeps lastSuccessAt through every failure", async () => {
    fetchMock.mockImplementation(lists(ACTIVE_1, REVIEW_1));
    const { result } = await mount();
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    await advance(8000);
    expect(result.current.connection).toBe("offline");
    expect(result.current.lastSuccessAt).toEqual(new Date(START));
  });
});

describe("usePolledQueue: what counts as a failed poll", () => {
  async function liveThen(next: Fetch) {
    fetchMock.mockImplementation(lists(ACTIVE_1, REVIEW_1));
    const rendered = await mount();
    const kept = rendered.result.current.snapshot;
    fetchMock.mockImplementation(next);
    await advance(2000);
    return { ...rendered, kept };
  }

  it("fails the whole poll when an active item has tier null, and keeps the old snapshot", async () => {
    const { result, kept } = await liveThen(
      lists([item({ report_id: "x", tier: null })], REVIEW_2),
    );
    expect(result.current.connection).toBe("stale");
    expect(result.current.snapshot).toBe(kept);
    expect(result.current.lastSuccessAt).toEqual(new Date(START));
  });

  it("fails the whole poll when a review item has no failure_reason", async () => {
    const { result, kept } = await liveThen(
      lists(ACTIVE_2, [reviewItem({ report_id: "x", failure_reason: null })]),
    );
    expect(result.current.connection).toBe("stale");
    expect(result.current.snapshot).toBe(kept);
  });

  it("fails the whole poll when the active list is not contiguous per incident", async () => {
    const split = [
      item({ report_id: "a", incident_id: "i-1" }),
      item({ report_id: "b", incident_id: null }),
      item({ report_id: "c", incident_id: "i-1" }),
    ];
    const { result, kept } = await liveThen(lists(split, REVIEW_2));
    expect(result.current.connection).toBe("stale");
    expect(result.current.snapshot).toBe(kept);
  });

  it("fails the poll when either response is not 2xx, and takes nothing from the other", async () => {
    const { result, kept } = await liveThen((url) =>
      Promise.resolve(url === ACTIVE_URL ? reply({ items: ACTIVE_2 }) : reply({}, 503)),
    );
    expect(result.current.connection).toBe("stale");
    expect(result.current.snapshot).toBe(kept);
  });

  it("fails the poll when the active request is the one that is not 2xx", async () => {
    const { result, kept } = await liveThen((url) =>
      Promise.resolve(url === ACTIVE_URL ? reply({}, 500) : reply({ items: REVIEW_2 })),
    );
    expect(result.current.connection).toBe("stale");
    expect(result.current.snapshot).toBe(kept);
  });

  it("fails the poll when a body is not JSON", async () => {
    const { result, kept } = await liveThen((url) =>
      Promise.resolve(
        url === ACTIVE_URL
          ? ({
              ok: true,
              status: 200,
              json: () => Promise.reject(new SyntaxError("bad")),
            } as Response)
          : reply({ items: REVIEW_2 }),
      ),
    );
    expect(result.current.connection).toBe("stale");
    expect(result.current.snapshot).toBe(kept);
  });

  it("fails the poll when a body has no items array", async () => {
    const { result, kept } = await liveThen((url) =>
      Promise.resolve(url === ACTIVE_URL ? reply({ items: ACTIVE_2 }) : reply({ items: "none" })),
    );
    expect(result.current.connection).toBe("stale");
    expect(result.current.snapshot).toBe(kept);
  });

  it("fails the poll when a body is null", async () => {
    const { result, kept } = await liveThen(() => Promise.resolve(reply(null)));
    expect(result.current.connection).toBe("stale");
    expect(result.current.snapshot).toBe(kept);
  });

  it("fails the poll on a network error", async () => {
    const { result, kept } = await liveThen(() => Promise.reject(new TypeError("Failed to fetch")));
    expect(result.current.connection).toBe("stale");
    expect(result.current.snapshot).toBe(kept);
  });

  it("an empty queue is a success", async () => {
    fetchMock.mockImplementation(lists([], []));
    const { result } = await mount();
    expect(result.current.connection).toBe("live");
    expect(result.current.snapshot).toEqual({ active: [], review: [] });
  });
});

describe("usePolledQueue: atomic replacement", () => {
  it("never renders the lists of two different polls together", async () => {
    const renders: (QueueSnapshot | null)[] = [];
    fetchMock.mockImplementation(lists(ACTIVE_1, REVIEW_1));
    const { result } = renderHook(() => {
      const polled = usePolledQueue();
      renders.push(polled.snapshot);
      return polled;
    });
    await advance(0);
    fetchMock.mockImplementation(lists(ACTIVE_2, REVIEW_2));
    await advance(2000);
    expect(result.current.snapshot).toEqual({ active: ACTIVE_2, review: REVIEW_2 });

    for (const snapshot of renders) {
      if (snapshot === null) continue;
      const first = snapshot.active === ACTIVE_1 && snapshot.review === REVIEW_1;
      const second = snapshot.active === ACTIVE_2 && snapshot.review === REVIEW_2;
      expect(first || second).toBe(true);
    }
  });

  it("does not replace the active list when only the review request failed", async () => {
    fetchMock.mockImplementation(lists(ACTIVE_1, REVIEW_1));
    const { result } = await mount();
    fetchMock.mockImplementation((url) =>
      url === ACTIVE_URL
        ? Promise.resolve(reply({ items: ACTIVE_2 }))
        : Promise.reject(new TypeError("x")),
    );
    await advance(2000);
    expect(result.current.snapshot).toEqual({ active: ACTIVE_1, review: REVIEW_1 });
  });
});

describe("usePolledQueue: timeout", () => {
  it("aborts both requests at 5 s and counts one failed poll", async () => {
    fetchMock.mockImplementation((_url, init) => hang(init?.signal));
    const { result } = renderHook(() => usePolledQueue());
    await advance(4999);
    expect(signalOf(0).aborted).toBe(false);
    expect(signalOf(1).aborted).toBe(false);
    expect(result.current.connection).toBe("connecting");

    await advance(1);
    expect(signalOf(0).aborted).toBe(true);
    expect(signalOf(1).aborted).toBe(true);
    expect(result.current.connection).toBe("offline"); // the first failure from Connecting
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await advance(2000);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("counts a timeout as a single failure: Live goes to Stale, not Offline", async () => {
    fetchMock.mockImplementationOnce(lists(ACTIVE_1, REVIEW_1));
    fetchMock.mockImplementationOnce(lists(ACTIVE_1, REVIEW_1));
    fetchMock.mockImplementation((_url, init) => hang(init?.signal));
    const { result } = await mount();
    await advance(7000);
    expect(result.current.connection).toBe("stale");
  });

  it("does not time out a poll that answers in time", async () => {
    fetchMock.mockImplementation(lists(ACTIVE_1, REVIEW_1));
    await mount();
    await advance(1000);
    expect(signalOf(0).aborted).toBe(false);
    expect(signalOf(1).aborted).toBe(false);
  });
});

describe("usePolledQueue: pollNow", () => {
  it("aborts the poll in flight without counting it as a failure, and polls at once", async () => {
    fetchMock.mockImplementationOnce(lists(ACTIVE_1, REVIEW_1));
    fetchMock.mockImplementationOnce(lists(ACTIVE_1, REVIEW_1));
    fetchMock.mockImplementation((_url, init) => hang(init?.signal));
    const { result } = await mount();
    await advance(2000); // second poll is now in flight, calls 2 and 3
    expect(fetchMock).toHaveBeenCalledTimes(4);

    act(() => result.current.pollNow());
    expect(signalOf(2).aborted).toBe(true);
    expect(signalOf(3).aborted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(6);
    expect(urlsOf(fetchMock.mock.calls.slice(4))).toEqual([ACTIVE_URL, REVIEW_URL]);
    await advance(0);
    expect(result.current.connection).toBe("live");
  });

  it("cancels the pending timer, so no second poll follows 2 s later", async () => {
    fetchMock.mockImplementation(lists(ACTIVE_1, REVIEW_1));
    const { result } = await mount();
    await advance(1500);
    act(() => result.current.pollNow());
    await advance(0);
    expect(fetchMock).toHaveBeenCalledTimes(4);
    await advance(499); // 2 s after the first poll, where the cancelled timer would have fired
    expect(fetchMock).toHaveBeenCalledTimes(4);
    await advance(1501); // 2 s after the pollNow poll settled
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it("replaces the snapshot with the new poll's answer", async () => {
    fetchMock.mockImplementation(lists(ACTIVE_1, REVIEW_1));
    const { result } = await mount();
    fetchMock.mockImplementation(lists(ACTIVE_2, REVIEW_2));
    act(() => result.current.pollNow());
    await advance(0);
    expect(result.current.snapshot).toEqual({ active: ACTIVE_2, review: REVIEW_2 });
  });

  it("discards a late success from the superseded poll, even if it resolves after the new one", async () => {
    const pending: {
      url: string;
      resolve: (response: Response) => void;
      reject: (e: Error) => void;
    }[] = [];
    fetchMock.mockImplementation(
      (url) =>
        new Promise<Response>((resolve, reject) => {
          pending.push({ url, resolve, reject });
        }),
    );
    const { result } = renderHook(() => usePolledQueue());
    expect(pending).toHaveLength(2); // the old poll

    act(() => result.current.pollNow());
    expect(pending).toHaveLength(4); // the new poll

    // The new poll answers first, with the newer data.
    await act(async () => {
      for (const p of pending.slice(2)) {
        p.resolve(reply({ items: p.url === ACTIVE_URL ? ACTIVE_2 : REVIEW_2 }));
      }
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.snapshot).toEqual({ active: ACTIVE_2, review: REVIEW_2 });
    const newerAt = result.current.lastSuccessAt;
    expect(newerAt).toEqual(new Date(START));

    // Then the old poll's fetches, which ignored the abort, resolve with stale data.
    vi.setSystemTime(START + 1000);
    await act(async () => {
      for (const p of pending.slice(0, 2)) {
        p.resolve(reply({ items: p.url === ACTIVE_URL ? ACTIVE_1 : REVIEW_1 }));
      }
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.snapshot).toEqual({ active: ACTIVE_2, review: REVIEW_2 });
    expect(result.current.lastSuccessAt).toBe(newerAt);
    expect(result.current.connection).toBe("live");
  });

  it("discards a late success from the superseded poll while the new poll is still in flight", async () => {
    const pending: { url: string; resolve: (response: Response) => void }[] = [];
    fetchMock.mockImplementation(
      (url) =>
        new Promise<Response>((resolve) => {
          pending.push({ url, resolve });
        }),
    );
    const { result } = renderHook(() => usePolledQueue());
    act(() => result.current.pollNow());

    await act(async () => {
      for (const p of pending.slice(0, 2)) {
        p.resolve(reply({ items: p.url === ACTIVE_URL ? ACTIVE_1 : REVIEW_1 }));
      }
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.snapshot).toBeNull();
    expect(result.current.connection).toBe("connecting");
    expect(result.current.lastSuccessAt).toBeNull();
    // and it scheduled nothing: the only live poll is the new one
    await advance(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("discards a late failure from the superseded poll", async () => {
    const pending: {
      url: string;
      resolve: (response: Response) => void;
      reject: (e: Error) => void;
    }[] = [];
    fetchMock.mockImplementation(
      (url) =>
        new Promise<Response>((resolve, reject) => {
          pending.push({ url, resolve, reject });
        }),
    );
    const { result } = renderHook(() => usePolledQueue());
    act(() => result.current.pollNow());

    await act(async () => {
      for (const p of pending.slice(2)) {
        p.resolve(reply({ items: p.url === ACTIVE_URL ? ACTIVE_2 : REVIEW_2 }));
      }
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.connection).toBe("live");

    await act(async () => {
      for (const p of pending.slice(0, 2)) p.reject(new TypeError("Failed to fetch"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(result.current.connection).toBe("live");
    expect(result.current.snapshot).toEqual({ active: ACTIVE_2, review: REVIEW_2 });
  });

  it("a second pollNow supersedes the first the same way", async () => {
    fetchMock.mockImplementation((_url, init) => hang(init?.signal));
    const { result } = renderHook(() => usePolledQueue());
    act(() => result.current.pollNow());
    act(() => result.current.pollNow());
    expect(fetchMock).toHaveBeenCalledTimes(6);
    expect(signalOf(0).aborted).toBe(true);
    expect(signalOf(2).aborted).toBe(true);
    expect(signalOf(4).aborted).toBe(false);
    await advance(0);
    expect(result.current.connection).toBe("connecting");
  });

  it("keeps the same pollNow function across renders", async () => {
    fetchMock.mockImplementation(lists(ACTIVE_1, REVIEW_1));
    const { result } = await mount();
    const first = result.current.pollNow;
    await advance(2000);
    expect(result.current.pollNow).toBe(first);
  });
});

describe("usePolledQueue: unmount", () => {
  it("aborts the requests in flight and starts nothing afterwards", async () => {
    fetchMock.mockImplementation((_url, init) => hang(init?.signal));
    const { unmount } = renderHook(() => usePolledQueue());
    unmount();
    expect(signalOf(0).aborted).toBe(true);
    expect(signalOf(1).aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await advance(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("clears the pending poll timer and the tick", async () => {
    fetchMock.mockImplementation(lists(ACTIVE_1, REVIEW_1));
    const { unmount } = await mount();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    await advance(60_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("ignores an answer that arrives after unmount", async () => {
    let finish: () => void = () => undefined;
    fetchMock.mockImplementation(
      (url) =>
        new Promise<Response>((resolve) => {
          finish = () => resolve(reply({ items: url === ACTIVE_URL ? ACTIVE_1 : REVIEW_1 }));
        }),
    );
    const { unmount } = renderHook(() => usePolledQueue());
    unmount();
    finish();
    await advance(0);
    expect(vi.getTimerCount()).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("makes pollNow a no-op after unmount", () => {
    fetchMock.mockImplementation(lists(ACTIVE_1, REVIEW_1));
    const { result, unmount } = renderHook(() => usePolledQueue());
    const { pollNow } = result.current;
    unmount();
    pollNow();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe("useNow", () => {
  it("re-renders every second with the current time", () => {
    const { result } = renderHook(() => useNow());
    expect(result.current).toEqual(new Date(START));
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current).toEqual(new Date(START + 1000));
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(result.current).toEqual(new Date(START + 3000));
  });

  it("takes the interval as an argument and stops on unmount", () => {
    const { result, unmount } = renderHook(() => useNow(5000));
    act(() => {
      vi.advanceTimersByTime(4999);
    });
    expect(result.current).toEqual(new Date(START));
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toEqual(new Date(START + 5000));
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
