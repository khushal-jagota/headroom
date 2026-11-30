import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onConnected, retryLiveSocket, startLiveSocket, stopLiveSocket, subscribeLive } from "../src/lib/liveSocket";
import { FakeWebSocket, stubPage, stubPageDocument } from "./support/fakeLiveSocket";

// Distinct risks that no other test reaches: the socket owner's frame routing, its sequence
// check, what a subscriber is told on a drop or a refusal, and the desktop connection. The
// consumers are tested against a fake of this module, and the change stream against its states.
const handlers = () => ({ ready: vi.fn(), change: vi.fn(), updateNeeded: vi.fn() });
const subscriber = () => ({ frame: vi.fn(), lost: vi.fn() });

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
    socket.serve(null, "ready", { heartbeat_ms: 15_000 });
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
    socket.serve(first.id, "ended", { status: 409, detail: "Conversation view is upgrading" });
    expect(refused.lost).toHaveBeenCalledWith({ status: 409, detail: "Conversation view is upgrading" });
    socket.serve(second.id, "snapshot", { n: 1 });
    expect(kept.frame).toHaveBeenCalledWith("snapshot", { n: 1 });
    expect(handler.ready).toHaveBeenCalledTimes(1);
    expect(socket.closed).toBe(false);
  });

  // Distinct risk: a subscriber subscribes again inside its own `lost`. That must wait for the
  // one reopen timer and go out on the next socket, and must not open a socket of its own.
  it("tells every subscriber of a drop, and sends a subscription made at once on the next socket", async () => {
    const { handler, socket } = await open();
    socket.ready();
    const two = subscriber();
    const again = subscriber();
    const one = { frame: vi.fn(), lost: vi.fn(() => { subscribeLive({ kind: "navigation" }, again); }) };
    subscribeLive({ kind: "navigation" }, one);
    subscribeLive({ kind: "navigation" }, two);
    socket.drop(4002);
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
