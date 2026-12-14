import { LIVE_MAX_CLIENT_FRAME_BYTES, live_method, live_report, type LiveRequest, type LiveResponse } from "../../../server/live_updates/contracts";
import { SEND_SOCKET_WAIT_MS } from "./requestLimit/config";

let transport: WebSocket | null = null;
let nextId = 0;
// A socket drop discards the last answer for each report. A request
// keeps its own base, since another answer can overtake it.
const reports = new Map<string, { path: string; digest: string; body: string }>();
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

/** Only an owner send with a durable message ID can switch transports after dispatch.
 * Both paths submit the same body against the same receipt and share one deadline. */
export function liveRequest(path: string, init: RequestInit, signal: AbortSignal,
  sendOverHttp?: () => Promise<Response>): Promise<Response> | null {
  const socket = transport;
  if (!socket || socket.readyState !== WebSocket.OPEN || live_method(path) !== (init.method ?? "GET")) return null;
  const { body } = init;
  if (body != null && typeof body !== "string") return null;
  const headers = new Headers(init.headers);
  if (headers.has("authorization")) return null;
  const id = ++nextId;
  const report = live_report(path);
  const cached = report ? reports.get(report) : undefined;
  const previous = cached?.path === path ? cached : undefined;
  const request: LiveRequest = {
    op: "request", id, path, known: previous?.digest, body: body ?? undefined,
    sha: headers.get("x-panels-app-sha") ?? undefined,
  };
  if (body && body.length > LIVE_MAX_CLIENT_FRAME_BYTES) return null;
  const frame = JSON.stringify(request);
  if (new TextEncoder().encode(frame).length > LIVE_MAX_CLIENT_FRAME_BYTES) return null;

  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    socket.send(frame);
    const fallback = sendOverHttp && setTimeout(() => complete(), SEND_SOCKET_WAIT_MS);
    function finish() {
      clearTimeout(fallback);
      pending.delete(id);
      signal.removeEventListener("abort", abort);
    }
    const abort = () => { finish(); reject(signal.reason); };
    function complete(answer?: LiveResponse) {
      finish();
      if (!answer) {
        if (sendOverHttp) resolve(sendOverHttp());
        else reject(new TypeError("Live connection closed"));
        return;
      }
      if (report && answer.digest && answer.body.length <= LIVE_MAX_CLIENT_FRAME_BYTES) {
        reports.set(report, { path, digest: answer.digest, body: answer.body });
      }
      const unchanged = answer.status === 304 && previous;
      resolve(new Response(unchanged ? previous.body : answer.body, {
        status: unchanged ? 200 : answer.status,
        headers: { "content-type": "application/json", ...(answer.refused ? { "x-panels-write-admitted": "false" } : {}) },
      }));
    }
    pending.set(id, complete);
    signal.addEventListener("abort", abort, { once: true });
  });
}
