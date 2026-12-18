import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clientFetch } from "../src/lib/clientIdentity";
import { get } from "svelte/store";
import { LIVE_CLOSE_CODES } from "../../server/live_updates/contracts";
import { connectionStatus, onConnected, retryLiveSocket, startLiveSocket, stopLiveSocket, subscribeLive } from "../src/lib/liveSocket";
import { FakeWebSocket, stubPage, stubPageDocument } from "./support/fakeLiveSocket";

// Distinct risks that no other test reaches: the socket owner's frame routing, its sequence
// check, what a subscriber is told on a drop or a refusal, and the desktop connection. The
// consumers are tested against a fake of this module, and the change stream against its states.
const handlers = () => ({ ready: vi.fn(), change: vi.fn(), updateNeeded: vi.fn() });
const subscriber = () => ({ frame: vi.fn(), lost: vi.fn() });
const desktopConnection = {
  address: "https://panels.test",
  identity: { kind: "desktop", device_id: "d1", version: "1.2.3", bridge_version: 3 },
};

function desktopWakeFixture() {
  const navigator = { onLine: true };
  const network = new EventTarget();
  let onResume: ((at: number) => void) | undefined;
  const unsubscribe = vi.fn(() => { onResume = undefined; });
  const liveConnection = vi.fn(async () => desktopConnection);
  vi.stubGlobal("addEventListener", network.addEventListener.bind(network));
  vi.stubGlobal("removeEventListener", network.removeEventListener.bind(network));
  vi.stubGlobal("navigator", navigator);
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false })));
  vi.stubGlobal("panels", {
    liveConnection,
    onResume: (listener: (at: number) => void) => {
      onResume = listener;
      return unsubscribe;
    },
  });
  return {
    wake: (at = Date.now()) => onResume?.(at),
    setOnline: (online: boolean) => { navigator.onLine = online; },
    networkEvent: (type: "offline" | "online") => network.dispatchEvent(new Event(type)),
    liveConnection,
    unsubscribe,
  };
}

async function open(handler = handlers()) {
  startLiveSocket(handler);
  await vi.advanceTimersByTimeAsync(0);
  return { handler, socket: FakeWebSocket.current };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("addEventListener", vi.fn());
  vi.stubGlobal("removeEventListener", vi.fn());
  stubPage();
  vi.stubGlobal("document", stubPageDocument());
});

afterEach(() => {
  stopLiveSocket();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("live socket", () => {
  it("says hello first, subscribes after ready, and routes frames by subscription", async () => {
    const { handler, socket } = await open();
    const early = subscriber();
    subscribeLive({ kind: "conversation_events", conversationId: "c1", params: { after: "7" } }, early);
    socket.open();
    expect(socket.sent).toEqual([expect.objectContaining({ op: "hello", client: expect.objectContaining({ kind: "browser" }) })]);
    socket.serve(null, "ready", { heartbeat_ms: 15_000, requests: true });
    expect(handler.ready).toHaveBeenCalledTimes(1);
    expect(socket.subscribes()).toEqual([
      { op: "subscribe", id: expect.any(String), kind: "conversation_events", conversation_id: "c1", params: { after: "7" } },
    ]);
    const id = (socket.subscribes()[0] as { id: string }).id;
    const other = subscriber();
    const stopOther = subscribeLive({ kind: "navigation", params: { view: "{}" } }, other);
    socket.serve(id, "conversation-event", { sequence: 8 });
    socket.change();
    expect(early.frame).toHaveBeenCalledWith("conversation-event", { sequence: 8 });
    expect(other.frame).not.toHaveBeenCalled();
    expect(handler.change).toHaveBeenCalledTimes(1);
    // Two tickets share one summary slot. B can finish before A's 304.
    const read = (ticket: string) => clientFetch(`/api/artifact-catalog/ticket/${ticket}?limit=1`).then(response => response.text());
    const lastId = () => (socket.sent.at(-1) as { id: number }).id;
    const first = read("a");
    socket.serve(null, "response", { id: lastId(), status: 200, body: "a.md", digest: "a" });
    expect(await first).toBe("a.md");
    const a = read("a"), idA = lastId();
    expect(socket.sent.at(-1)).toMatchObject({ known: "a" });
    const b = read("b");
    expect(socket.sent.at(-1)).not.toHaveProperty("known");
    socket.serve(null, "response", { id: lastId(), status: 200, body: "b.md", digest: "b" });
    socket.serve(null, "response", { id: idA, status: 304, body: "" });
    expect(await Promise.all([a, b])).toEqual(["a.md", "b.md"]);
    stopOther();
    stopOther();
    expect(socket.sent.filter((frame) => frame.op === "unsubscribe")).toHaveLength(1);
  });

  it("ends one subscription with the server's status and leaves the socket open", async () => {
    const { handler, socket } = await open();
    socket.ready();
    const refused = subscriber();
    const kept = subscriber();
    subscribeLive({ kind: "conversation_view", conversationId: "c" }, refused);
    subscribeLive({ kind: "navigation" }, kept);
    const [first, second] = socket.subscribes() as Array<{ id: string }>;
    socket.serve(first.id, "ended", { status: 409, detail: "Refresh required: conversation view version changed" });
    expect(refused.lost).toHaveBeenCalledWith({ status: 409, detail: "Refresh required: conversation view version changed" });
    socket.serve(second.id, "snapshot", { n: 1 });
    expect(kept.frame).toHaveBeenCalledWith("snapshot", { n: 1 });
    expect(handler.ready).toHaveBeenCalledTimes(1);
    expect(socket.closed).toBe(false);
  });

  // Distinct risk: a subscriber subscribes again inside its own `lost`. That must wait for the
  // one reopen timer and go out on the next socket, and must not open a socket of its own.
  it("tells every subscriber of a drop, and sends a subscription made at once on the next socket", async () => {
    const { handler, socket } = await open();
    socket.open();
    socket.serve(null, "ready", { requests: true });
    const path = "/api/chief/conversation/send";
    const write = clientFetch(path, { method: "POST", body: "{}" });
    expect(socket.sent.at(-1)).toMatchObject({ op: "request", path });
    const two = subscriber();
    const again = subscriber();
    const one = { frame: vi.fn(), lost: vi.fn(() => { subscribeLive({ kind: "navigation" }, again); }) };
    subscribeLive({ kind: "navigation" }, one);
    subscribeLive({ kind: "navigation" }, two);
    socket.drop(4002);
    await expect(write).rejects.toThrow("Live connection closed");
    expect(one.lost).toHaveBeenCalledWith("dropped");
    expect(two.lost).toHaveBeenCalledWith("dropped");
    expect(FakeWebSocket.all).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(FakeWebSocket.all).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    const next = FakeWebSocket.current;
    expect(next).not.toBe(socket);
    next.ready();
    expect(next.subscribes()).toHaveLength(1);
    expect(next.sent.some(frame => frame.op === "request")).toBe(false);
    expect(handler.ready).toHaveBeenCalledTimes(2);
  });

  // Distinct risk: feeds that wait for the next socket hang if the signal misses a ready socket.
  // A Try now while connected never moves the status, and update needed leaves no socket.
  it("tells its listeners of every ready socket, after a Try now too, and not after update needed", async () => {
    const connected = vi.fn();
    const stop = onConnected(connected);
    const { socket } = await open();
    socket.ready();
    expect(connected).toHaveBeenCalledTimes(1);
    retryLiveSocket();
    await vi.advanceTimersByTimeAsync(0);
    FakeWebSocket.current.ready();
    expect(connected).toHaveBeenCalledTimes(2);
    FakeWebSocket.current.drop(4001);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(connected).toHaveBeenCalledTimes(2);
    expect(FakeWebSocket.all).toHaveLength(2);
    stop();
  });

  it("treats a skipped sequence number as a drop", async () => {
    const { handler, socket } = await open();
    socket.ready();
    const watcher = subscriber();
    subscribeLive({ kind: "navigation" }, watcher);
    socket.sequence += 1;
    socket.change();
    expect(socket.closed).toBe(true);
    expect(watcher.lost).toHaveBeenCalledWith("dropped");
    expect(handler.change).not.toHaveBeenCalled();
  });

  it("opens the desktop socket at the address and with the identity that the bridge gives", async () => {
    const identity = { kind: "desktop", device_id: "d1", version: "1.2.3", bridge_version: 3 };
    vi.stubGlobal("panels", { liveConnection: async () => ({ address: "https://panels-vps.example.ts.net", identity }) });
    vi.stubGlobal("location", { href: "panels://app/index.html" });
    const { socket } = await open();
    expect(socket.url).toBe("wss://panels-vps.example.ts.net/api/live");
    socket.open();
    expect(socket.sent[0]).toEqual({ op: "hello", client: identity });
  });
});

describe("desktop wake recovery", () => {
  it("replaces a silent ready socket at wake and restores its feed when the replacement is ready", async () => {
    const { wake } = desktopWakeFixture();
    const { handler, socket } = await open();
    socket.ready();
    const retiredFrame = socket.onmessage!;
    const feed = { kind: "navigation" } as const;
    const again = subscriber();
    const before = { frame: vi.fn(), lost: vi.fn(() => subscribeLive(feed, again)) };
    subscribeLive(feed, before);

    wake();
    expect(get(connectionStatus)).toBe("unreachable");
    expect(socket.closed).toBe(true);
    expect(before.lost).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(0);
    const next = FakeWebSocket.current;
    expect(next).not.toBe(socket);
    next.open();
    retiredFrame({ data: JSON.stringify({ seq: 2, sub: null, kind: "ready" }) });
    expect(get(connectionStatus)).toBe("unreachable");
    expect(next.subscribes()).toHaveLength(0);
    next.serve(null, "ready", {});
    expect(get(connectionStatus)).toBe("connected");
    expect(next.subscribes()).toHaveLength(1);
    expect(handler.ready).toHaveBeenCalledTimes(2);
  });

  it("retries within one second while the route returns and ends fast retries at ready", async () => {
    const { wake } = desktopWakeFixture();
    const { socket } = await open();
    socket.ready();
    wake();
    await vi.advanceTimersByTimeAsync(50);
    FakeWebSocket.current.drop();
    await vi.advanceTimersByTimeAsync(999);
    expect(FakeWebSocket.all).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(50);
    FakeWebSocket.current.drop();
    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeWebSocket.all).toHaveLength(4);
    FakeWebSocket.current.ready();
    expect(get(connectionStatus)).toBe("connected");

    FakeWebSocket.current.drop();
    await vi.advanceTimersByTimeAsync(1000);
    FakeWebSocket.current.drop();
    await vi.advanceTimersByTimeAsync(2999);
    expect(FakeWebSocket.all).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeWebSocket.all).toHaveLength(6);
  });

  it("times out an unready socket and a stalled bridge lookup, then returns to ordinary deadlines", async () => {
    const { wake, liveConnection, setOnline, networkEvent } = desktopWakeFixture();
    const { socket } = await open();
    socket.ready();
    const resumedAt = Date.now();
    await vi.advanceTimersByTimeAsync(50);
    wake(resumedAt);
    await vi.advanceTimersByTimeAsync(0);
    const stalled = FakeWebSocket.current;
    stalled.open();
    await vi.advanceTimersByTimeAsync(1999);
    expect(stalled.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(stalled.closed).toBe(true);

    let resolveConnection!: (connection: typeof desktopConnection) => void;
    liveConnection.mockReturnValueOnce(new Promise((resolve) => { resolveConnection = resolve; }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(liveConnection).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(2500);
    setOnline(false);
    networkEvent("offline");
    setOnline(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(FakeWebSocket.all).toHaveLength(3);
    const late = FakeWebSocket.current;
    resolveConnection(desktopConnection);
    await vi.advanceTimersByTimeAsync(2000);
    networkEvent("online");
    await vi.advanceTimersByTimeAsync(0);
    expect(FakeWebSocket.all).toHaveLength(3);
    expect(late.closed).toBe(false);
    late.drop();
    await vi.advanceTimersByTimeAsync(2999);
    expect(FakeWebSocket.all).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeWebSocket.all).toHaveLength(4);
  });

  it.each(["resume first", "online first"])("uses one attempt when the route returns and %s", async (order) => {
    const { wake, setOnline, networkEvent, liveConnection } = desktopWakeFixture();
    const { socket } = await open();
    socket.ready();
    setOnline(false);
    networkEvent("offline");
    setOnline(true);
    if (order === "resume first") {
      wake();
      networkEvent("online");
    } else {
      const resumedAt = Date.now();
      networkEvent("online");
      wake(resumedAt);
    }

    await vi.advanceTimersByTimeAsync(0);
    expect(liveConnection).toHaveBeenCalledTimes(2);
    expect(FakeWebSocket.all).toHaveLength(2);
    expect(socket.closed).toBe(true);
    // Both orders inherit the wake deadline.
    await vi.advanceTimersByTimeAsync(2000);
    expect(FakeWebSocket.current.closed).toBe(true);
  });

  it("replaces an attempt from the offline period immediately and respects update required", async () => {
    const { wake, setOnline, networkEvent } = desktopWakeFixture();
    const { handler, socket } = await open();
    socket.ready();
    setOnline(false);
    networkEvent("offline");
    wake();
    await vi.advanceTimersByTimeAsync(0);
    const offline = FakeWebSocket.current;
    expect(get(connectionStatus)).toBe("offline");
    setOnline(true);
    networkEvent("online");
    await vi.advanceTimersByTimeAsync(0);
    expect(offline.closed).toBe(true);
    expect(FakeWebSocket.all).toHaveLength(3);
    FakeWebSocket.current.drop(LIVE_CLOSE_CODES.update_needed);
    expect(handler.updateNeeded).toHaveBeenCalledOnce();

    setOnline(false);
    networkEvent("offline");
    wake();
    setOnline(true);
    networkEvent("online");
    expect(get(connectionStatus)).toBe("connected");
    await vi.advanceTimersByTimeAsync(8000);
    expect(FakeWebSocket.all).toHaveLength(3);
  });

  it("unsubscribes on stop and cancels recovery while a retry waits", async () => {
    const { wake, unsubscribe } = desktopWakeFixture();
    await open();
    wake();
    await vi.advanceTimersByTimeAsync(0);
    FakeWebSocket.current.drop();
    stopLiveSocket();
    wake();
    await vi.advanceTimersByTimeAsync(8000);
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(FakeWebSocket.all).toHaveLength(2);
  });
});
