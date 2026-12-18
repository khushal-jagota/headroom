/** How far the server's clock runs ahead of this device's. A device with a wrong clock still
 * counts server times, such as when an update started, correctly. The server says its time in the
 * live socket's heartbeat, to the millisecond, and in the Date header of each HTTP reply, to the
 * second. The header stands in only until a heartbeat arrives. */
let offsetMs: number | null = null;
let fromHeartbeat = false;

export function noteServerTime(serverTime: number, source: "heartbeat" | "header", receivedAt = Date.now()): void {
  if (!Number.isFinite(serverTime) || (source === "header" && fromHeartbeat)) return;
  offsetMs = serverTime - receivedAt;
  fromHeartbeat = source === "heartbeat";
}

/** A time on the server's clock, as this device's clock reads it. */
export function onDeviceClock(serverTime: number): number {
  return serverTime - (offsetMs ?? 0);
}
