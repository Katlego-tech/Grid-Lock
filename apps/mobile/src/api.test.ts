import { postReport } from "./api";

const request = { description: "Smoke", coords: { lat: -26.2, lon: 28.04 }, landmark: null };
const KEY = "33333333-3333-4333-8333-333333333333";
const baseUrl = "https://api.example.test";

function reply(status: number, body?: unknown) {
  return jest.fn().mockResolvedValue({
    status,
    json: async () => {
      if (body === undefined) throw new SyntaxError("no body");
      return body;
    },
  });
}

describe("postReport", () => {
  it("POSTs the request with the key, JSON headers and body", async () => {
    const fetchImpl = reply(202, { report_id: "r1", received_at: "t1" });
    const result = await postReport(request, KEY, { fetchImpl, baseUrl });
    expect(result).toEqual({ kind: "accepted", report_id: "r1", received_at: "t1" });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.example.test/api/reports");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "Content-Type": "application/json", "Idempotency-Key": KEY });
    expect(init.body).toBe(JSON.stringify(request));
  });

  it("strips one trailing slash from the base URL", async () => {
    const fetchImpl = reply(202, { report_id: "r", received_at: "t" });
    await postReport(request, KEY, { fetchImpl, baseUrl: "https://api.example.test/" });
    expect(fetchImpl.mock.calls[0][0]).toBe("https://api.example.test/api/reports");
  });

  it.each([400, 404, 409, 422, 429])("%i is rejected", async (status) => {
    expect(await postReport(request, KEY, { fetchImpl: reply(status), baseUrl })).toEqual({
      kind: "rejected",
      status,
    });
  });

  it.each([500, 502, 503])("%i is failed/server", async (status) => {
    expect(await postReport(request, KEY, { fetchImpl: reply(status), baseUrl })).toEqual({
      kind: "failed",
      reason: "server",
      status,
    });
  });

  it.each([200, 204, 301, 302])("unexpected %i is failed/server, not accepted", async (status) => {
    const fetchImpl = reply(status, { report_id: "r", received_at: "t" });
    expect(await postReport(request, KEY, { fetchImpl, baseUrl })).toEqual({
      kind: "failed",
      reason: "server",
      status,
    });
  });

  it.each([
    ["no body", undefined],
    ["empty object", {}],
    ["missing received_at", { report_id: "r" }],
    ["missing report_id", { received_at: "t" }],
    ["non-string ids", { report_id: 1, received_at: 2 }],
    ["null", null],
  ])("a 202 with %s is failed/server and invents no receipt", async (_n, body) => {
    expect(await postReport(request, KEY, { fetchImpl: reply(202, body), baseUrl })).toEqual({
      kind: "failed",
      reason: "server",
      status: 202,
    });
  });

  it("a fetch rejection is failed/network", async () => {
    const fetchImpl = jest.fn().mockRejectedValue(new TypeError("Network request failed"));
    expect(await postReport(request, KEY, { fetchImpl, baseUrl })).toEqual({
      kind: "failed",
      reason: "network",
    });
  });

  describe("timeout", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it("gives up after 10 s and aborts the request", async () => {
      let signal: AbortSignal | undefined;
      const fetchImpl = jest.fn((_u: unknown, init?: RequestInit) => {
        signal = init?.signal ?? undefined;
        return new Promise<never>(() => {});
      });
      const pendingResult = postReport(request, KEY, { fetchImpl, baseUrl });
      await jest.advanceTimersByTimeAsync(9_999);
      expect(signal?.aborted).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      expect(await pendingResult).toEqual({ kind: "failed", reason: "timeout" });
      expect(signal?.aborted).toBe(true);
    });
  });

  describe("base URL", () => {
    const saved = process.env.EXPO_PUBLIC_API_URL;
    afterEach(() => {
      if (saved === undefined) delete process.env.EXPO_PUBLIC_API_URL;
      else process.env.EXPO_PUBLIC_API_URL = saved;
    });

    it.each([undefined, ""])("throws naming EXPO_PUBLIC_API_URL when it is %p", async (v) => {
      if (v === undefined) delete process.env.EXPO_PUBLIC_API_URL;
      else process.env.EXPO_PUBLIC_API_URL = v;
      const fetchImpl = reply(202, { report_id: "r", received_at: "t" });
      await expect(postReport(request, KEY, { fetchImpl })).rejects.toThrow(/EXPO_PUBLIC_API_URL/);
      expect(fetchImpl).not.toHaveBeenCalled();
    });

    it("defaults to EXPO_PUBLIC_API_URL", async () => {
      process.env.EXPO_PUBLIC_API_URL = "https://env.example.test/";
      const fetchImpl = reply(202, { report_id: "r", received_at: "t" });
      await postReport(request, KEY, { fetchImpl });
      expect(fetchImpl.mock.calls[0][0]).toBe("https://env.example.test/api/reports");
    });
  });
});
