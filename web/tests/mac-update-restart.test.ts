/** The Mac app restart that finishes an update. Session storage does not survive it, and a failed
 *  bridge call must not send the press to the web install, which leaves the Mac app behind. */
import { describe, expect, it } from "vitest";
import { discardRestartCopy, keepForRestart, restoreAfterRestart, type RestartCopy, type RestartCopyStore } from "../src/lib/updates/restartHandoff";
import { updateRoute } from "../src/lib/updates/route";

class MemorySession implements Storage {
  private values = new Map<string, string>();
  get length() { return this.values.size; }
  clear() { this.values.clear(); }
  getItem(key: string) { return this.values.get(key) ?? null; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  removeItem(key: string) { this.values.delete(key); }
  setItem(key: string, value: string) { this.values.set(key, value); }
}
function memoryCopies(): RestartCopyStore & { copies: Map<string, RestartCopy> } {
  const copies = new Map<string, RestartCopy>();
  return {
    copies,
    async put(copy) { copies.set(copy.scope, structuredClone(copy)); },
    async take(scope) { const copy = copies.get(scope) ?? null; copies.delete(scope); return copy; },
  };
}

describe("Mac app restart handoff", () => {
  // Risk: a draft, an unsent message or the id that finds saved writes is lost in the restart.
  it("carries edits and handoff ids to the new session once, and nothing else", async () => {
    const before = new MemorySession();
    before.setItem("panels:composer-draft:owner:chief", "half a thought");
    before.setItem("panels.sent-messages.owner:chief", "[]");
    before.setItem("panels.update-session:https://home", "write-session");
    before.setItem("panels.attachment-update-session:https://home", "file-session");
    before.setItem("panels.update-fields:https://home", "[{\"value\":\"edited\"}]");
    before.setItem("panels:review-decision:t1", "kept in this tab only");
    const copies = memoryCopies();
    await keepForRestart(before, copies, "https://home", 1_000);

    const after = new MemorySession();
    after.setItem("panels:composer-draft:owner:chief", "typed after the restart");
    expect(await restoreAfterRestart(after, copies, "https://home", 2_000)).toBe(4);
    expect(after.getItem("panels:composer-draft:owner:chief")).toBe("typed after the restart");
    expect(after.getItem("panels.update-session:https://home")).toBe("write-session");
    expect(after.getItem("panels.attachment-update-session:https://home")).toBe("file-session");
    expect(after.getItem("panels.update-fields:https://home")).toBe("[{\"value\":\"edited\"}]");
    expect(after.getItem("panels:review-decision:t1")).toBeNull();
    expect(copies.copies.size).toBe(0);
  });

  // Risk: an update that stopped without a restart leaves a copy that a later launch restores
  // over edits that were since sent or cleared.
  it("discards the copy in the same session, after a cancelled update and after a day", async () => {
    const session = new MemorySession();
    session.setItem("panels:composer-draft:owner:chief", "draft");
    const copies = memoryCopies();
    await keepForRestart(session, copies, "https://home", 1_000);
    session.removeItem("panels:composer-draft:owner:chief");
    expect(await restoreAfterRestart(session, copies, "https://home", 2_000)).toBe(0);
    expect(session.getItem("panels:composer-draft:owner:chief")).toBeNull();
    expect(copies.copies.size).toBe(0);

    // The update stopped without a restart. A later launch must not bring back the old draft.
    await keepForRestart(session, copies, "https://home", 1_000);
    await discardRestartCopy(session, copies, "https://home");
    expect(await restoreAfterRestart(new MemorySession(), copies, "https://home", 2_000)).toBe(0);

    await keepForRestart(session, copies, "https://home", 1_000);
    expect(await restoreAfterRestart(new MemorySession(), copies, "https://home", 1_000 + 24 * 60 * 60 * 1000)).toBe(0);
  });

  it("refuses to report a copy that was not written", async () => {
    const session = new MemorySession();
    const failing: RestartCopyStore = { put: async () => { throw new Error("disk full"); }, take: async () => null };
    await expect(keepForRestart(session, failing, "https://home")).rejects.toThrow("disk full");
  });
});

describe("Update press route", () => {
  // Risk: a failed bridge call silently sent the Mac app's press to the web install.
  it("keeps a failed bridge call in the Mac app and leaves browsers on the web install", async () => {
    expect(await updateRoute(undefined)).toBe("web");
    expect(await updateRoute({ supportsDesktopUpdate: async () => false })).toBe("web");
    expect(await updateRoute({ supportsDesktopUpdate: async () => true })).toBe("native");
    expect(await updateRoute({ macUpdateAvailable: async () => true })).toBe("native");
    expect(await updateRoute({ supportsDesktopUpdate: async () => { throw new Error("bridge closed"); } })).toBe("bridge_failed");
  });
});
