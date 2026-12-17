import { clientFetch, type RequestTransport } from "./clientIdentity";
import { mutationHeaders } from "./releaseMonitor";
import { RequestLimitError } from "./requestLimit/limit";

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export type JsonObject = { [key: string]: JsonValue };

export type FetchOptions = {
  method?: string;
  cache?: RequestCache;
  body?: unknown;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  /** A request that is slow for a known reason names its own time limit. */
  limitMs?: number;
  transport?: RequestTransport;
  /** Optional response evidence. Domain results and error behavior stay unchanged. */
  responseMetadata?: { decodedBytes?: number };
};

export class PlannerFetchError extends Error {
  code: string;
  detail?: unknown;
  status?: number;
  isPlannerError?: boolean;

  constructor(message: string, code: string, extra: Partial<PlannerFetchError> = {}) {
    super(message);
    this.name = "PlannerFetchError";
    this.code = code;
    Object.assign(this, extra);
  }
}

function makePlannerError(envelope: JsonObject, status: number): PlannerFetchError {
  return new PlannerFetchError(String(envelope.message || "request failed"), String(envelope.code), {
    detail: envelope.detail,
    status,
    isPlannerError: true
  });
}

/** No answer is not a refusal. A write that got no answer can still be saved. */
function noAnswer(method: string): PlannerFetchError {
  return new PlannerFetchError(
    ["GET", "HEAD", "OPTIONS"].includes(method)
      ? "The server did not answer in time."
      : "The server did not answer in time. Check the result before another attempt.",
    "timeout"
  );
}

export async function fetchJson<T = unknown>(path: string, options: FetchOptions = {}): Promise<T> {
  let headers: Record<string, string> = { ...(options.headers || {}) };
  const method = (options.method || "GET").toUpperCase();
  if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
    headers = await mutationHeaders(headers);
  }
  const init: RequestInit = {
    method: options.method || "GET",
    headers,
    cache: options.cache,
    signal: options.signal
  };
  if (options.body !== undefined && options.body !== null) {
    init.body = JSON.stringify(options.body);
    headers["Content-Type"] = "application/json";
  }

  let response: Response;
  let raw: string;
  try {
    response = await clientFetch(path, init, options.limitMs, options.transport);
    raw = await response.text();
  } catch (error) {
    if (error instanceof RequestLimitError) throw noAnswer(method);
    throw new PlannerFetchError("network error", "network");
  }
  if (options.responseMetadata) {
    options.responseMetadata.decodedBytes = new TextEncoder().encode(raw).byteLength;
  }
  if (response.ok) {
    try {
      return (raw === "" ? {} : JSON.parse(raw)) as T;
    } catch {
      throw new PlannerFetchError("invalid JSON in response", "bad_json", {
        status: response.status
      });
    }
  }

  let parsed: unknown = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  if (
    parsed &&
    typeof parsed === "object" &&
    "error" in parsed &&
    parsed.error &&
    typeof parsed.error === "object" &&
    "code" in parsed.error
  ) {
    throw makePlannerError(parsed.error as JsonObject, response.status);
  }
  // A route that answers with a `detail` sentence meant that sentence as its whole message.
  const detail = parsed && typeof parsed === "object" && "detail" in parsed ? parsed.detail : undefined;
  throw new PlannerFetchError(
    typeof detail === "string" && detail !== "" ? detail : `HTTP ${response.status}`,
    "http_error",
    { status: response.status }
  );
}

export async function fetchText(path: string): Promise<string> {
  const response = await clientFetch(path);
  if (!response.ok) {
    throw new PlannerFetchError(`HTTP ${response.status}`, "http_error", {
      status: response.status
    });
  }
  return response.text();
}
