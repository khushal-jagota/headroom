import { LIVE_MAX_CLIENT_FRAME_BYTES, live_method, live_report, type LiveRequest, type LiveResponse } from "../../../server/live_updates/contracts";

let transport: WebSocket | null = null;
let nextId = 0;
// A socket drop discards the last answer for each of the four reports. A request
// keeps its own base, since another answer can overtake it.
const reports = new Map<string, { digest: string; body: string }>();
const pending = new Map<number, (answer?: LiveResponse) => void>();

export function openLiveRequests(socket: WebSocket): void {
  transport = socket;
}

export function closeLiveRequests(): void {
  transport = null;
  reports.clear();
  for (const finish of pending.values()) finish();
}

export function answerLiveRequest(answer: LiveResponse): void {
  pending.get(answer.id)?.(answer);
}

/** Only an unsent request can take the HTTP path. A lost answer has the same
 * uncertain outcome as a dropped HTTP response, including for owner sends. */
export function liveRequest(path: string, init: RequestInit, signal: AbortSignal): Promise<Response> | null {
  const socket = transport;
  if (!socket || socket.readyState !== WebSocket.OPEN || live_method(path) !== (init.method ?? "GET")) return null;
  const { body } = init;
  if (body != null && typeof body !== "string") return null;
  const headers = new Headers(init.headers);
  if (headers.has("authorization")) return null;
  const id = ++nextId;
  const report = live_report(path);
  const previous = report ? reports.get(report) : undefined;
  const request: LiveRequest = {
    op: "request", id, path, known: previous?.digest, body: body ?? undefined,
    sha: headers.get("x-panels-app-sha") ?? undefined,
  };
  if (body && body.length > LIVE_MAX_CLIENT_FRAME_BYTES) return null;
  const frame = JSON.stringify(request);
  if (new TextEncoder().encode(frame).length > LIVE_MAX_CLIENT_FRAME_BYTES) return null;

  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => { pending.delete(id); reject(signal.reason); };
    socket.send(frame);
    pending.set(id, answer => {
      pending.delete(id);
      signal.removeEventListener("abort", abort);
      if (!answer) return reject(new TypeError("Live connection closed"));
      if (report && answer.digest && answer.body.length <= LIVE_MAX_CLIENT_FRAME_BYTES) {
        reports.set(report, { digest: answer.digest, body: answer.body });
      }
      const unchanged = answer.status === 304 && previous;
      resolve(new Response(unchanged ? previous.body : answer.body, {
        status: unchanged ? 200 : answer.status,
        headers: { "content-type": "application/json", ...(answer.refused ? { "x-panels-write-admitted": "false" } : {}) },
      }));
    });
    signal.addEventListener("abort", abort, { once: true });
  });
}
