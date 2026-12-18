import { noteServerTime } from "./serverClock";
import { writable } from "svelte/store";
import { LIVE_CLOSE_CODES, LIVE_HEARTBEAT_MS, LIVE_SOCKET_PATH } from "../../../server/live_updates/contracts";
import { answerLiveRequest, closeLiveRequests, openLiveRequests } from "./liveRequests";
import type { LiveClientFrame, LiveEnvelope, LiveResponse, LiveSubscriptionKind } from "../../../server/live_updates/contracts";
import type { PanelsBridge } from "../../../desktop/src/bridge";
import { browserClientIdentity } from "./clientIdentity";
import {
  flushConnectionEvents, recordProbe, startConnectionLog, stopConnectionLog, watchStream, type EndReason,
} from "./connectionLog";
import { CONNECTION_PROBE_TIMEOUT_MS, UPDATE_RECOVERY_POLL_MS } from "./updates/config";

// One WebSocket carries every live feed of the page: the change signal and each subscription
// (navigation view, conversation view tail, conversation tail). macOS Chromium closes every
// HTTP/2 connection when a network interface address changes, which killed four event streams
// at once. A WebSocket runs on its own HTTP/1.1 connection and survives that.
//
// This module is the one owner of "is Panels connected?". It publishes `connectionStatus`, and
// every screen reads it. A drop is the socket's trouble, not a feed's: each subscriber is told
// that the socket dropped and subscribes again at once, and the subscribe goes out when the
// next socket is ready. The socket's reopen timer is the only wait. The server replays nothing.

/** The page's own reopen delay after a drop of a socket that had been ready. */
const REOPEN_AFTER_DROP_MS = 1_000;

const WAKE_RECOVERY_MS = 8_000;
const WAKE_RETRY_MS = 1_000;
const WAKE_ATTEMPT_MS = 2_000;

/** The wait before a feed asks again after the server refused or broke that one feed. */
export const LIVE_FEED_RETRY_MS = 1_500;

/**
 * Whether Panels is connected. The page is `connecting` until its first socket is ready: that is
 * a start, so no card shows. After that, a lost socket is `unreachable` at once and the card
 * shows. When the operating system reports no network, it is `offline` at once instead, because
 * the server is not at fault.
 */
export type ConnectionStatus = "connecting" | "connected" | "unreachable" | "offline";

export const connectionStatus = writable<ConnectionStatus>("connecting");

/**
 * Why a subscription ended. `dropped`: the socket went, and the subscriber subscribes again at
 * once. `ended`: the server ended this one feed without a status. An object: the server refused
 * the subscription with the status that the old route would send.
 */
export type LiveLoss = "dropped" | "ended" | { status: number; detail: unknown };

export interface LiveSubscriber {
  /** One payload of the feed, already parsed. `event` is the old stream's event name. */
  frame(event: string, data: unknown): void;
  /** The subscription is over. It does not come back by itself. */
  lost(loss: LiveLoss): void;
}

export interface LiveSocketHandlers {
  /** The server accepted the first frame. The socket is live. */
  ready(): void;
  /** The change signal. It carries nothing. */
  change(): void;
  /** The server closed with "update needed". The page does not reopen the socket. */
  updateNeeded(): void;
}

interface Subscription {
  id: string;
  kind: LiveSubscriptionKind;
  conversationId?: string;
  params: Record<string, string>;
  subscriber: LiveSubscriber;
  sent: boolean;
}

let handlers: LiveSocketHandlers | null = null;
let socket: WebSocket | null = null;
let ready = false;
/** Whether the open socket was ever ready. A socket that never was reopens at the slower pace. */
let wasReady = false;
let lastSeq = 0;
let opening = false;
let attemptId = 0;
let attemptStartedAt = 0;
let attemptNeedsNetworkRetry = false;
let networkWasOffline = false;
let onlineAttemptId: number | null = null;
let wakeRetryUntil = 0;
let wakeAttemptTimer: number | null = null;
let stopWatchingResume: (() => void) | undefined;
let silenceTimer: number | null = null;
let reopenTimer: number | null = null;
let watch: ReturnType<typeof watchStream> | null = null;
const subscriptions = new Map<string, Subscription>();
let nextSubscriptionId = 0;
/** The server's heartbeat, from its ready frame. The contract's value stands in until one arrives. */
let heartbeatMs = LIVE_HEARTBEAT_MS;
let probing = false;
/** The server said "update needed". No socket opens again until the page asks for one. */
let updateNeeded = false;
const connectedListeners = new Set<() => void>();

/** Start the page's connection. Only a started page writes `connectionStatus`. */
export function startLiveSocket(next: LiveSocketHandlers): void {
  if (handlers !== null) return;
  handlers = next;
  updateNeeded = false;
  startConnectionLog();
  window.addEventListener("offline", onNetworkOffline);
  window.addEventListener("online", onNetworkOnline);
  stopWatchingResume = desktopBridge()?.onResume?.(onResume);
  networkWasOffline = navigator.onLine === false;
  connectionStatus.set(networkWasOffline ? "offline" : "connecting");
  ensureSocket();
}

export function stopLiveSocket(): void {
  handlers = null;
  // The page is closing its connection. Its feeds go with it, so none is told to subscribe again.
  subscriptions.clear();
  stopConnectionLog();
  window.removeEventListener("offline", onNetworkOffline);
  window.removeEventListener("online", onNetworkOnline);
  stopWatchingResume?.();
  stopWatchingResume = undefined;
  wakeRetryUntil = 0;
  onlineAttemptId = null;
  clearReopen();
  closeSocket();
  connectionStatus.set("connecting");
}

/**
 * Call `listener` each time a socket of the started page becomes ready: the first one, and each
 * one after a drop or a Try now. Whatever went unseen while there was none can be read then. The
 * returned function stops it.
 */
export function onConnected(listener: () => void): () => void {
  connectedListeners.add(listener);
  return () => { connectedListeners.delete(listener); };
}

function setStatus(next: ConnectionStatus): void {
  if (handlers !== null) connectionStatus.set(next);
}

/**
 * Ask the server whether it answers, and keep the answer in the connection log. A lost socket
 * asks once. The desktop app's Try again asks too.
 */
export async function probeServer(): Promise<boolean> {
  const sent = Date.now();
  try {
    const response = await fetch("/api/meta", { signal: AbortSignal.timeout(CONNECTION_PROBE_TIMEOUT_MS), cache: "no-store" });
    recordProbe(response.ok, Date.now() - sent);
    return response.ok;
  } catch {
    recordProbe(false, Date.now() - sent);
    return false;
  }
}

/**
 * A lost socket shows the card at once. The drop of a socket that had been ready asks the server
 * once, for the connection log. A reopen that fails asks nothing more.
 */
function socketLost(hadBeenReady: boolean): void {
  if (handlers === null) return;
  if (navigator.onLine === false) {
    networkWasOffline = true;
    return setStatus("offline");
  }
  setStatus("unreachable");
  if (!hadBeenReady || probing) return;
  probing = true;
  void probeServer().finally(() => { probing = false; });
}

/** The operating system's own word that the network went or came back. */
function onNetworkOffline(): void {
  networkWasOffline = true;
  attemptNeedsNetworkRetry = true;
  setStatus("offline");
}

function onNetworkOnline(): void {
  if (!networkWasOffline) return;
  networkWasOffline = false;
  if (handlers === null) return;
  if (updateNeeded) return setStatus("connected");
  // The route can already be usable when resume reaches the page, before this event arrives.
  const reuseAttempt = hasCurrentAttempt() && !attemptNeedsNetworkRetry;
  if (!ready || !reuseAttempt) setStatus("unreachable");
  if (!reuseAttempt) replaceSocket();
  onlineAttemptId = attemptId;
}

function hasCurrentAttempt(): boolean {
  return opening || socket !== null;
}

function onResume(resumedAt: number): void {
  if (handlers === null || updateNeeded) return;
  // Keep the post-wake attempt that the online edge already picked.
  const reuseAttempt = hasCurrentAttempt() && !attemptNeedsNetworkRetry &&
    onlineAttemptId === attemptId && attemptStartedAt >= resumedAt;
  if (reuseAttempt && ready) return;
  wakeRetryUntil = resumedAt + WAKE_RECOVERY_MS;
  if (reuseAttempt) return armWakeAttempt(attemptId);
  if (ready) socketLost(true);
  replaceSocket();
}

/** The owner's Try now can explicitly retry after an update-required close. */
export function retryLiveSocket(): void {
  updateNeeded = false;
  replaceSocket();
}

function replaceSocket(): void {
  clearReopen();
  closeSocket();
  ensureSocket();
}

/**
 * Subscribe to one feed. The subscribe frame goes out once the socket is ready, and the socket
 * opens first if it is not open. The returned function ends the subscription and is safe to
 * call more than once.
 */
export function subscribeLive(
  feed: { kind: LiveSubscriptionKind; conversationId?: string; params?: Record<string, string> },
  subscriber: LiveSubscriber,
): (() => void) & { update(params: Record<string, string>): boolean } {
  const subscription: Subscription = {
    id: `s${++nextSubscriptionId}`,
    kind: feed.kind,
    conversationId: feed.conversationId,
    params: feed.params ?? {},
    subscriber,
    sent: false,
  };
  subscriptions.set(subscription.id, subscription);
  if (ready) sendSubscribe(subscription);
  else ensureSocket();
  const stop = () => {
    if (subscriptions.get(subscription.id) !== subscription) return;
    subscriptions.delete(subscription.id);
    if (subscription.sent) send({ op: "unsubscribe", id: subscription.id });
  };
  // New parameters on the open subscription. False when it is not open on a ready socket.
  const update = (params: Record<string, string>): boolean => {
    if (subscriptions.get(subscription.id) !== subscription || !subscription.sent || !ready) return false;
    subscription.params = params;
    send({ op: "rescope", id: subscription.id, params });
    return true;
  };
  return Object.assign(stop, { update });
}

function send(frame: LiveClientFrame): void {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
}

function sendSubscribe(subscription: Subscription): void {
  subscription.sent = true;
  send({
    op: "subscribe",
    id: subscription.id,
    kind: subscription.kind,
    ...(subscription.conversationId === undefined ? {} : { conversation_id: subscription.conversationId }),
    params: subscription.params,
  });
}

function ensureSocket(): void {
  if (socket !== null || reopenTimer !== null || opening || updateNeeded) return;
  void openSocket();
}

/** The desktop app's preload gives the page its bridge. A browser has none. */
function desktopBridge(): PanelsBridge | undefined {
  return (globalThis as { panels?: PanelsBridge }).panels;
}

/** The server address and who the app is. The desktop page cannot use its own origin for this. */
async function target(): Promise<{ url: string; identity: LiveClientFrame & { op: "hello" } } | null> {
  const bridge = desktopBridge();
  if (bridge !== undefined) {
    const connection = await bridge.liveConnection();
    if (connection === null) return null;
    return { url: socketUrl(connection.address), identity: { op: "hello", client: connection.identity } };
  }
  return { url: socketUrl(location.href), identity: { op: "hello", client: browserClientIdentity() } };
}

function socketUrl(base: string): string {
  const url = new URL(LIVE_SOCKET_PATH, base);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.toString();
}

async function openSocket(): Promise<void> {
  const attempt = ++attemptId;
  opening = true;
  attemptStartedAt = Date.now();
  attemptNeedsNetworkRetry = navigator.onLine === false;
  armWakeAttempt(attempt);
  let where: Awaited<ReturnType<typeof target>>;
  try {
    where = await target();
  } catch {
    where = null;
  }
  if (attempt !== attemptId) return;
  opening = false;
  const own = watchStream("/api/live");
  let opened: WebSocket | null = null;
  // With no server address yet (the desktop app before setup), there is nothing to connect to.
  if (where !== null) {
    try {
      opened = new WebSocket(where.url);
    } catch {
      // A refused address counts as a socket that never opened.
    }
  }
  if (where === null || opened === null) {
    own.ended("close");
    failOpening();
    return;
  }
  const hello = where.identity;
  socket = opened;
  watch = own;
  ready = false;
  wasReady = false;
  lastSeq = 0;
  armSilence(opened);
  opened.onopen = () => {
    if (socket === opened) opened.send(JSON.stringify(hello));
  };
  opened.onmessage = (message) => {
    if (socket !== opened) return;
    receive(opened, message.data);
  };
  opened.onerror = () => undefined;
  opened.onclose = (event) => {
    if (socket !== opened) return;
    if (event.code === LIVE_CLOSE_CODES.update_needed) end(opened, "close", event.code, "update_needed");
    else end(opened, "close", event.code, "drop");
  };
}

function failOpening(): void {
  clearWakeAttempt();
  opening = false;
  wasReady = false;
  scheduleReopen();
  loseSubscribers("dropped");
  socketLost(false);
}

function receive(own: WebSocket, raw: unknown): void {
  let envelope: LiveEnvelope;
  try {
    envelope = JSON.parse(String(raw)) as LiveEnvelope;
  } catch {
    return end(own, "close", undefined, "drop");
  }
  // Each frame is the next number. A skipped number means that a frame was lost.
  if (envelope.seq !== lastSeq + 1) return end(own, "sequence_gap", undefined, "drop");
  lastSeq = envelope.seq;
  armSilence(own);
  if (envelope.sub === null) {
    if (envelope.kind === "ready") {
      const announced = (envelope.data as { heartbeat_ms?: unknown } | undefined)?.heartbeat_ms;
      if (typeof announced === "number" && announced > 0) heartbeatMs = announced;
      armSilence(own);
      if ((envelope.data as { requests?: boolean } | undefined)?.requests) openLiveRequests(own);
      ready = true;
      wasReady = true;
      wakeRetryUntil = 0;
      clearWakeAttempt();
      watch?.opened();
      for (const subscription of subscriptions.values()) if (!subscription.sent) sendSubscribe(subscription);
      flushConnectionEvents();
      setStatus("connected");
      if (handlers !== null) for (const listener of [...connectedListeners]) listener();
      handlers?.ready();
    } else if (envelope.kind === "response") answerLiveRequest(envelope.data as LiveResponse);
    else if (envelope.kind === "heartbeat" && typeof envelope.data === "string") noteServerTime(Date.parse(envelope.data), "heartbeat");
    else if (envelope.kind === "change") handlers?.change();
    return;
  }
  const subscription = subscriptions.get(envelope.sub);
  if (!subscription) return;
  if (envelope.kind === "ended") {
    subscriptions.delete(subscription.id);
    const data = envelope.data as { status?: number; detail?: unknown; reason?: string } | undefined;
    subscription.subscriber.lost(typeof data?.status === "number" ? { status: data.status, detail: data.detail } : "ended");
    return;
  }
  subscription.subscriber.frame(envelope.kind, envelope.data);
}

/** A wake attempt gets two seconds to reach ready, including the bridge lookup. */
function armWakeAttempt(attempt: number): void {
  clearWakeAttempt();
  const deadline = attemptStartedAt + WAKE_ATTEMPT_MS;
  // Keep the ordinary deadline if the shorter deadline would fall outside wake recovery.
  if (deadline >= wakeRetryUntil || Date.now() >= wakeRetryUntil) return;
  wakeAttemptTimer = window.setTimeout(() => {
    wakeAttemptTimer = null;
    if (attempt !== attemptId || ready || Date.now() >= wakeRetryUntil) return;
    if (socket !== null) {
      end(socket, "silence", undefined, "drop");
    } else {
      attemptId += 1;
      failOpening();
    }
  }, Math.max(0, deadline - Date.now()));
}

function clearWakeAttempt(): void {
  if (wakeAttemptTimer !== null) window.clearTimeout(wakeAttemptTimer);
  wakeAttemptTimer = null;
}

/** A socket that sends no frame for two and a half heartbeats counts as lost. */
function armSilence(own: WebSocket): void {
  if (silenceTimer !== null) window.clearTimeout(silenceTimer);
  silenceTimer = window.setTimeout(() => {
    silenceTimer = null;
    if (socket === own) end(own, "silence", undefined, "drop");
  }, heartbeatMs * 2.5);
}

/** The one place a socket ends. Every subscriber is told, and the consumers recover themselves. */
function end(own: WebSocket, reason: EndReason, closeCode: number | undefined, how: "drop" | "update_needed"): void {
  if (socket !== own) return;
  clearWakeAttempt();
  own.onopen = own.onmessage = own.onclose = null;
  try { own.close(); } catch { /* already closed */ }
  socket = null;
  closeLiveRequests();
  ready = false;
  if (silenceTimer !== null) window.clearTimeout(silenceTimer);
  silenceTimer = null;
  watch?.ended(reason, { close_code: closeCode, last_seq: lastSeq });
  watch = null;
  if (how === "update_needed") {
    updateNeeded = true;
    wakeRetryUntil = 0;
    loseSubscribers("dropped");
    // The server answered, so Panels is reachable. The existing update prompt reads the status.
    setStatus("connected");
    return handlers?.updateNeeded();
  }
  scheduleReopen();
  loseSubscribers("dropped");
  socketLost(wasReady);
}

/** Close the socket without reporting a drop: the page itself asked for it. */
function closeSocket(): void {
  attemptId += 1;
  opening = false;
  clearWakeAttempt();
  const own = socket;
  if (own === null) return;
  own.onopen = own.onmessage = own.onclose = null;
  try { own.close(); } catch { /* already closed */ }
  socket = null;
  closeLiveRequests();
  ready = false;
  if (silenceTimer !== null) window.clearTimeout(silenceTimer);
  silenceTimer = null;
  watch?.ended("close", { last_seq: lastSeq });
  watch = null;
  loseSubscribers("dropped");
}

/** Every subscriber is told once. A subscriber that subscribes again waits for the next socket. */
function loseSubscribers(loss: LiveLoss): void {
  const lost = [...subscriptions.values()];
  subscriptions.clear();
  for (const subscription of lost) subscription.subscriber.lost(loss);
}

/** The page reopens a lost socket while the change stream runs or a subscriber waits. */
function scheduleReopen(): void {
  if ((handlers === null && subscriptions.size === 0) || reopenTimer !== null) return;
  const delay = Date.now() + WAKE_RETRY_MS < wakeRetryUntil
    ? WAKE_RETRY_MS
    : wasReady ? REOPEN_AFTER_DROP_MS : UPDATE_RECOVERY_POLL_MS;
  reopenTimer = window.setTimeout(() => {
    reopenTimer = null;
    ensureSocket();
  }, delay);
}

function clearReopen(): void {
  if (reopenTimer !== null) window.clearTimeout(reopenTimer);
  reopenTimer = null;
}
