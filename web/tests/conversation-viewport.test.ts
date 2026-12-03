import { describe, expect, it } from "vitest";
import { scrollTarget, transcriptHidden } from "../src/components/conversation/viewport/placement";

const nothing = { savedText: false, sent: false, free: false, pinned: false, newest: false };

describe("where a placed thread belongs", () => {
  it("keeps a reader who scrolled away where they are, even while the dock opens", () => {
    expect(scrollTarget({ ...nothing, free: true, pinned: true, newest: true })).toBe("free");
  });
  it("holds a send's pin over the newest line while the dock opens", () => {
    expect(scrollTarget({ ...nothing, pinned: true, newest: true })).toBe("pinned");
  });
  it("puts a sent message at the top over the pin and the newest line", () => {
    expect(scrollTarget({ ...nothing, sent: true, pinned: true, newest: true })).toBe("sent");
  });
  it("restores the saved line before anything else", () => {
    expect(scrollTarget({ savedText: true, sent: true, free: true, pinned: true, newest: true })).toBe("saved");
  });
  it("leaves a newest line that a stream is still moving toward to that motion", () => {
    expect(scrollTarget(nothing)).toBe("none");
  });
});

describe("the hidden transcript", () => {
  const unplaced = { placementReady: false, entryPhase: "idle", newOutgoing: false, history: true };
  it("hides an unplaced thread, even when a new send is in it", () => {
    // The send from a dock that was never opened: the thread would show at its top.
    expect(transcriptHidden({ ...unplaced, newOutgoing: true })).toBe(true);
  });
  it("shows the first send of a conversation with no history at once", () => {
    expect(transcriptHidden({ ...unplaced, newOutgoing: true, history: false })).toBe(false);
  });
  it("shows a placed thread, and hides it while its reader loads", () => {
    expect(transcriptHidden({ ...unplaced, placementReady: true })).toBe(false);
    expect(transcriptHidden({ ...unplaced, placementReady: true, entryPhase: "loading" })).toBe(true);
  });
});
