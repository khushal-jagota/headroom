/** What the page shows while the connection drops, and what a send does then.
 *
 * Risk: a short drop faded the window and put up the sign, and a send while down said "may not
 * have arrived" although nothing left. The sign now waits a few seconds, and a send waits for
 * the connection or stops with a note. Lost connection Ticket, faults 1 and 2.
 */

import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { connectionStatus } from "../src/lib/liveSocket";
import { CONNECTION_SIGN_DELAY_MS, isPanelsUnreachable, isPastUnreachable, reachPanels, shownConnection } from "../src/lib/connectionSign";

beforeEach(() => { vi.useFakeTimers(); connectionStatus.set("connected"); });
afterEach(() => { connectionStatus.set("connected"); vi.useRealTimers(); });

describe("the connection sign", () => {
  it("shows nothing for a drop shorter than the delay, and shows a longer one until the return", () => {
    connectionStatus.set("unreachable");
    vi.advanceTimersByTime(CONNECTION_SIGN_DELAY_MS - 1);
    expect(get(shownConnection)).toBe("connected");
    connectionStatus.set("connected");
    connectionStatus.set("unreachable");
    vi.advanceTimersByTime(CONNECTION_SIGN_DELAY_MS - 1);
    expect(get(shownConnection)).toBe("connected");
    vi.advanceTimersByTime(1);
    expect(get(shownConnection)).toBe("unreachable");
    connectionStatus.set("connected");
    expect(get(shownConnection)).toBe("connected");
  });
});

describe("a send while the connection drops", () => {
  it("goes at once when connected, and waits through a short drop", async () => {
    await expect(reachPanels("Not sent.")).resolves.toBeUndefined();
    connectionStatus.set("unreachable");
    let done = false;
    const waiting = reachPanels("Not sent.").then(() => { done = true; });
    vi.advanceTimersByTime(2_000);
    await Promise.resolve();
    expect(done).toBe(false);
    connectionStatus.set("connected");
    await waiting;
    expect(done).toBe(true);
  });

  it("stops with its note once the sign shows, and at once while it shows", async () => {
    connectionStatus.set("unreachable");
    const waiting = reachPanels("Not sent.").catch(error => error);
    vi.advanceTimersByTime(CONNECTION_SIGN_DELAY_MS);
    const first = await waiting;
    expect(isPanelsUnreachable(first) && first.message).toBe("Not sent.");
    const second = await reachPanels("Not done.").catch(error => error);
    expect(isPanelsUnreachable(second) && second.message).toBe("Not done.");
  });

  it("keeps a note from an earlier drop hidden when a later drop shows", async () => {
    connectionStatus.set("unreachable");
    vi.advanceTimersByTime(CONNECTION_SIGN_DELAY_MS);
    const note = await reachPanels("Not done.").catch(error => error);
    expect(isPastUnreachable(note, get(shownConnection))).toBe(false);
    connectionStatus.set("connected");
    expect(isPastUnreachable(note, get(shownConnection))).toBe(true);
    connectionStatus.set("unreachable");
    vi.advanceTimersByTime(CONNECTION_SIGN_DELAY_MS);
    expect(get(shownConnection)).toBe("unreachable");
    expect(isPastUnreachable(note, get(shownConnection))).toBe(true);
  });
});
