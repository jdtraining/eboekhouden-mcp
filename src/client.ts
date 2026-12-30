// Minimal client for the e-Boekhouden.nl REST API (https://api.e-boekhouden.nl/scalar/).
// Auth: POST /v1/session with the API token gives a short-lived session token,
// which is sent as "Authorization: Bearer <token>" on every other call.

const BASE_URL = "https://api.e-boekhouden.nl";

// Rate limiting: e-Boekhouden answers 429 (API_001) with a Retry-After header in seconds.
// A 429 means the request was refused, not processed, so retrying is safe even for POSTs.
const MAX_RETRIES = 3;
const MAX_WAIT_MS = 60_000; // Don't keep a tool call hanging longer than this per wait.
const REQUEST_TIMEOUT_MS = 30_000;
const SHUTDOWN_TIMEOUT_MS = 5_000;
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024; // 10 MiB cap on API response bodies.

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** How long to wait before retrying, from Retry-After (seconds or HTTP date), else 1s, 2s, 4s. */
export function retryDelayMs(retryAfter: string | null, attempt: number, now = Date.now()): number {
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
    const date = Date.parse(retryAfter);
    if (!Number.isNaN(date)) return Math.max(0, date - now);
  }
  return 1000 * 2 ** attempt;
}

/** fetch() that waits and retries when e-Boekhouden reports its rate limit (429). */
async function fetchWithRetry(send: () => Promise<Response>): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const res = await send();
    if (res.status !== 429 || attempt >= MAX_RETRIES) return res;
    const wait = retryDelayMs(res.headers.get("Retry-After"), attempt);
    if (wait > MAX_WAIT_MS) return res; // Too long to wait inside one tool call: report it instead.
    await res.body?.cancel();
    await sleep(wait);
  }
}

export type Query = Record<string, string | number | boolean | undefined>;

export class EBoekhoudenError extends Error {
  constructor(
    public status: number,
    public body: unknown,
    retryAfter?: string | null,
  ) {
    super(
      EBoekhoudenError.describe(status, body) +
        (status === 429
          ? ` (gave up waiting for the rate limit${retryAfter ? `; e-Boekhouden asks to wait ${retryAfter} seconds before trying again` : ""})`
          : ""),
    );
  }

  private static describe(status: number, body: unknown): string {
    if (body && typeof body === "object") {
      const b = body as Record<string, unknown>;
      const parts = [b.code, b.title, b.message, b.propertyName && `field: ${b.propertyName}`]
        .filter(Boolean)
        .join(" | ");
      const errors = Array.isArray(b.errors) && b.errors.length ? ` — ${b.errors.join("; ")}` : "";
      if (parts || errors) return `e-Boekhouden API error ${status}: ${parts}${errors}`;
    }
    return `e-Boekhouden API error ${status}: ${typeof body === "string" ? body : JSON.stringify(body)}`;
  }
}

/** A write was sent but no usable answer came back, so it may or may not have been processed. */
export class UnknownOutcomeError extends Error {
  constructor(method: string, path: string, cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(
      `No usable answer from e-Boekhouden to ${method} ${path} (${reason}). ` +
        "The change MAY HAVE BEEN SAVED anyway. Do not repeat this call yet: first look up in e-Boekhouden whether it was saved " +
        "(list_invoices, list_mutations or list_relations), otherwise you may create a duplicate.",
      { cause },
    );
  }
}

export class EBoekhoudenClient {
  private token?: string;
  private tokenExpiresAt = 0;
  private pendingSession?: Promise<string>;

  constructor(
    private apiToken: string,
    private source: string,
  ) {}

  private async getSessionToken(): Promise<string> {
    // Renew 60 seconds before expiry.
    if (this.token && Date.now() < this.tokenExpiresAt - 60_000) return this.token;
    if (!this.pendingSession) {
      this.pendingSession = this.createSession().finally(() => {
        this.pendingSession = undefined;
      });
    }
    return this.pendingSession;
  }

  private async createSession(): Promise<string> {
    const res = await fetchWithRetry(() =>
      fetch(`${BASE_URL}/v1/session`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ accessToken: this.apiToken, source: this.source }),
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    );
    const body = await parseBody(res);
    if (!res.ok) throw new EBoekhoudenError(res.status, body, res.headers.get("Retry-After"));
    const { token, expiresIn } = body as { token: string; expiresIn: number };
    this.token = token;
    this.tokenExpiresAt = Date.now() + expiresIn * 1000;
    return token;
  }

  async endSession(): Promise<void> {
    if (!this.token) return;
    const token = this.token;
    this.token = undefined;
    try {
      await fetch(`${BASE_URL}/v1/session`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
        redirect: "error",
        signal: AbortSignal.timeout(SHUTDOWN_TIMEOUT_MS),
      });
    } catch {
      // Best effort: the session expires on its own anyway.
    }
  }

  async request<T = unknown>(method: string, path: string, opts: { query?: Query; body?: unknown } = {}): Promise<T> {
    const url = new URL(path, BASE_URL);
    for (const [key, value] of Object.entries(opts.query ?? {})) {
      if (value !== undefined && value !== "") url.searchParams.append(key, String(value));
    }

    // True while a request has been sent and e-Boekhouden hasn't refused it.
    let maybeProcessed = false;

    const send = async () => {
      const token = await this.getSessionToken();
      return fetchWithRetry(async () => {
        maybeProcessed = true;
        const res = await fetch(url, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
            ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
          },
          body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
          redirect: "error",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        maybeProcessed = res.ok;
        return res;
      });
    };

    let res: Response;
    let body: unknown;
    try {
      res = await send();
      if (res.status === 401) {
        // Session expired or was revoked: get a fresh one and try once more.
        await res.body?.cancel();
        this.token = undefined;
        res = await send();
      }
      body = await parseBody(res);
    } catch (err) {
      if (method !== "GET" && maybeProcessed) throw new UnknownOutcomeError(method, path, err);
      throw err;
    }
    if (!res.ok) throw new EBoekhoudenError(res.status, body, res.headers.get("Retry-After"));
    return body as T;
  }
}

async function parseBody(res: Response): Promise<unknown> {
  const contentLength = Number(res.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
    await res.body?.cancel();
    throw new Error(`e-Boekhouden API response exceeded ${MAX_RESPONSE_BYTES} bytes.`);
  }

  const reader = res.body?.getReader();
  if (!reader) return null;

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error(`e-Boekhouden API response exceeded ${MAX_RESPONSE_BYTES} bytes.`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (totalBytes === 0) return null;
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const text = new TextDecoder().decode(combined);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
