import type {
  ReportCreateRequest as ContractRequest,
  ReportCreateResponse,
} from "@gridlock/contracts";

/**
 * The body of `POST /api/reports` as this app sends it (reporter-app design §6.1), narrowed from
 * the generated contract type: `coords` and `landmark` are always present, `null` when the
 * reporter gave none, and `category_hint` is never sent.
 */
export type ReportCreateRequest = Required<
  Pick<ContractRequest, "description" | "coords" | "landmark">
>;

/** Request timeout (reporter-app design §6.1). */
export const REQUEST_TIMEOUT_MS = 10_000;

export type PostReportResult =
  | ({ kind: "accepted" } & ReportCreateResponse)
  | { kind: "rejected"; status: number }
  | { kind: "failed"; reason: "network" | "timeout" | "server"; status?: number };

export interface PostReportOptions {
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  timeoutMs?: number;
}

function resolveBaseUrl(baseUrl: string | undefined): string {
  const url = baseUrl ?? process.env.EXPO_PUBLIC_API_URL;
  if (url === undefined || url === "") {
    throw new Error("EXPO_PUBLIC_API_URL is not set: the app does not know where to send reports");
  }
  return url.endsWith("/") ? url.slice(0, -1) : url;
}

/**
 * `POST {base}/api/reports` (reporter-app design §6.1). 202 is accepted, any 4xx is rejected, and
 * everything else (network error, timeout, 5xx, an unexpected status, a 202 without a usable body)
 * is a failure the caller queues and retries. Throws if the base URL is not configured.
 */
export async function postReport(
  request: ReportCreateRequest,
  idempotencyKey: string,
  opts: PostReportOptions = {},
): Promise<PostReportResult> {
  const base = resolveBaseUrl(opts.baseUrl);
  const doFetch = opts.fetchImpl ?? globalThis.fetch;
  const timeoutMs = opts.timeoutMs ?? REQUEST_TIMEOUT_MS;

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve("timeout");
    }, timeoutMs);
  });

  try {
    const outcome = await Promise.race([
      doFetch(`${base}/api/reports`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
        body: JSON.stringify(request),
        signal: controller.signal,
      }),
      timedOut,
    ]);
    if (outcome === "timeout") return { kind: "failed", reason: "timeout" };

    const { status } = outcome;
    if (status >= 400 && status < 500) return { kind: "rejected", status };
    if (status !== 202) return { kind: "failed", reason: "server", status };

    const body: unknown = await outcome.json().catch(() => null);
    if (typeof body === "object" && body !== null) {
      const { report_id, received_at } = body as Record<string, unknown>;
      if (typeof report_id === "string" && typeof received_at === "string") {
        return { kind: "accepted", report_id, received_at };
      }
    }
    return { kind: "failed", reason: "server", status };
  } catch {
    return { kind: "failed", reason: "network" };
  } finally {
    clearTimeout(timer);
  }
}
