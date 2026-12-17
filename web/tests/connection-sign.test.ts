/** What the page shows while the connection drops, and what a send does then.
 *
 * Risk: a short drop faded the window and put up the sign, and a send while down said "may not
 * have arrived" although nothing left. The sign now waits a few seconds, and a send waits for
 * the connection or stops with a note. A press made twice while it waits goes once, and a note
 * from an earlier drop does not come back. Lost connection Ticket, faults 1 and 2.
 */

import { get } from "svelte/store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { connectionStatus } from "../src/lib/liveSocket";
import { CONNECTION_SIGN_DELAY_MS, isPanelsUnreachable, isPastUnreachable, pressOnce, reachPanels, shownConnection } from "../src/lib/connectionSign";

beforeEach(() => { vi.useFakeTimers(); connectionStatus.set("connected"); });
afterEach(() => { connectionStatus.set("connected"); vi.useRealTimers(); });

describe("the connection sign and a send through one drop", () => {
  it("waits through a short drop, shows a longer one after the delay, and stops sends with a note that stays in its drop", async () => {
    // Connected: a send goes at once.
    await expect(reachPanels("Not sent.")).resolves.toBeUndefined();

    // A short drop shows nothing, and a send made in it goes when the connection is back.
    // Pressed twice while it waits, it still goes once.
    connectionStatus.set("unreachable");
    let sends = 0;
    const first = pressOnce("send-again:m1", async () => { await reachPanels("Not sent."); sends += 1; })
      .catch((problem: Error) => problem.message);
    let secondWent: boolean | undefined;
    const second = pressOnce("send-again:m1", async () => { await reachPanels("Not sent."); sends += 1; })
      .then(went => { secondWent = went; });
    await Promise.resolve(); await Promise.resolve();
    expect(secondWent).toBe(false);
    vi.advanceTimersByTime(2_000);
    await Promise.resolve();
    expect(sends).toBe(0);
    expect(get(shownConnection)).toBe("connected");
    connectionStatus.set("connected");
    expect(await first).toBe(true);
    await second;
    expect(sends).toBe(1);

    // The drop: the sign waits for the full delay, counted from the start of this drop.
    connectionStatus.set("unreachable");
    let stopped: unknown;
    const waiting = reachPanels("Not sent.").catch(error => { stopped = error; });
    vi.advanceTimersByTime(CONNECTION_SIGN_DELAY_MS - 1);
    expect(get(shownConnection)).toBe("connected");
    vi.advanceTimersByTime(1);
    expect(get(shownConnection)).toBe("unreachable");

    // The waiting send stops with its note once the sign shows, and a new press stops at once.
    await Promise.resolve(); await Promise.resolve();
    expect(isPanelsUnreachable(stopped) && stopped.message).toBe("Not sent.");
    await waiting;
    const note = await reachPanels("Not done.").catch(error => error);
    expect(isPanelsUnreachable(note) && note.message).toBe("Not done.");
    expect(isPastUnreachable(note, get(shownConnection))).toBe(false);

    // The return takes the sign and the note away.
    connectionStatus.set("connected");
    expect(get(shownConnection)).toBe("connected");
    expect(isPastUnreachable(note, get(shownConnection))).toBe(true);

    // A later drop does not bring the old note back.
    connectionStatus.set("unreachable");
    vi.advanceTimersByTime(CONNECTION_SIGN_DELAY_MS);
    expect(get(shownConnection)).toBe("unreachable");
    expect(isPastUnreachable(note, get(shownConnection))).toBe(true);
  });
});
