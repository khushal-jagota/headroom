import { afterEach, expect, it, vi } from "vitest";
import { applyingSkips, unloadedSkipKeys, isSkipped, limitSkips, mergeSkips, parseSkips, showsNewer, skipHistoryKeys, skipsFromWire, SKIP_LIMIT, stringifySkips, withSkip, type SkipList, type SkipMarks } from "../src/lib/review/skips";
import type { ReviewSkipEntry } from "../../server/review_skips/contracts";
import skipRuleCases from "../../server/review_skips/skip_rule_cases.json";
import type { NavigationReviewItem } from "../src/lib/navigation/contracts";

const message = (id: string, latest_sequence: number | null = null) =>
  ({ review_item_type: "message", conversation_id: id, address_id: `a-${id}`, owner_kind: "ticket", owner_id: "t1", title: "T", waiting_since: 5, latest_sequence, recap: "", recap_reference: null }) as const;
const ask = (id: string, waiting_since: number) => ({ review_item_type: "ask", conversation_id: id, waiting_since }) as const;
/** A Ticket card: its proposal by revision, its messages by conversation and sequence, and its ask. */
const ticket = (revision: number | null, messages: ReturnType<typeof message>[] = [], id = "t1", theAsk: ReturnType<typeof ask> | null = null, waiting_since = 1) =>
  ({ review_item_type: "ticket", ticket_id: id, title: "T", waiting_since: 1, messages, ask: theAsk,
    proposal: revision === null ? null : { review_item_type: "proposal", ticket_id: id, field: "brief", title: "T", waiting_since, proposal_field: "brief", proposal_revision: revision } }) as unknown as NavigationReviewItem;
const asCard = (value: unknown) => value as NavigationReviewItem;

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); vi.doUnmock("../src/lib/mutate"); });

it("a skip ends when the card shows a newer or new proposal, message or ask", () => {
  const list = withSkip({}, ticket(1, [message("c1", 10)], "t1", ask("c1", 7)), 1);
  expect(isSkipped(list, ticket(1, [message("c1", 10)], "t1", ask("c1", 7)))).toBe(true);
  expect(isSkipped(list, ticket(2, [message("c1", 10)], "t1", ask("c1", 7), 2))).toBe(false);
  expect(isSkipped(list, ticket(1, [message("c1", 11)], "t1", ask("c1", 7)))).toBe(false);
  expect(isSkipped(list, ticket(1, [message("c1", 10), message("c2", 3)], "t1", ask("c1", 7)))).toBe(false);
  expect(isSkipped(list, ticket(1, [message("c1", 10)], "t1", ask("c1", 9)))).toBe(false);
  expect(isSkipped(list, ticket(1, [message("c1", 10)], "t1", ask("c2", 7)))).toBe(false);
  expect(isSkipped(withSkip({}, ticket(null, [message("c1", 10)]), 1), ticket(3, [message("c1", 10)], "t1", null, 4))).toBe(false);
});

it("a skip does not end when the card loses a part, or is read from an older view", () => {
  const list = withSkip({}, ticket(2, [message("c1", 10), message("c2", 4)], "t1", ask("c1", 7), 3), 1);
  // A message was answered, the ask was answered, the proposal was decided: the card is smaller, not new.
  expect(isSkipped(list, ticket(2, [message("c1", 10)], "t1", ask("c1", 7), 3))).toBe(true);
  expect(isSkipped(list, ticket(null, [message("c2", 4)]))).toBe(true);
  expect(isSkipped(list, ticket(null, []))).toBe(true);
  // A tab with an older view shows an older proposal and older sequences.
  expect(isSkipped(list, ticket(1, [message("c1", 9)], "t1", ask("c1", 6), 2))).toBe(true);
});

it("a skip made from an older view does not make a newer skip older", () => {
  const newer = withSkip({}, ticket(2, [message("c1", 10)], "t1", ask("c1", 7), 3), 1);
  const merged = withSkip(newer, ticket(1, [message("c1", 8)], "t1", ask("c1", 5), 2), 2);
  expect(isSkipped(merged, ticket(2, [message("c1", 10)], "t1", ask("c1", 7), 3))).toBe(true);
  expect(isSkipped(merged, ticket(2, [message("c1", 11)], "t1", ask("c1", 7), 3))).toBe(false);
});

it("the count holds the skips that apply to loaded cards, and the skips of cards not loaded", () => {
  let list = withSkip({}, ticket(1, [], "changed"), 1);
  list = withSkip(list, ticket(1, [], "same"), 2);
  list = withSkip(list, ticket(1, [], "beyond"), 3);
  const keys = skipHistoryKeys(applyingSkips(list, [ticket(2, [], "changed", null, 2), ticket(1, [], "same")])).map(key => key.id);
  expect(keys).toEqual(["beyond", "same"]);
});

it("the unsent skips keep at most the limit, and drop the cards the page has not seen first, oldest first", () => {
  let list: SkipList = {};
  for (let index = 0; index < SKIP_LIMIT + 2; index += 1) list = withSkip(list, ticket(1, [], `t${index}`), index);
  const key = (id: string) => JSON.stringify(["ticket", id]);
  // t0 and t1 are the oldest, and the page has seen them. The two oldest unseen skips go instead.
  const capped = limitSkips(list, new Set([key("t0"), key("t1")]));
  expect(Object.keys(capped)).toHaveLength(SKIP_LIMIT);
  expect(Object.keys(capped)).toContain(key("t0"));
  expect(Object.keys(capped)).not.toContain(key("t2"));
  expect(Object.keys(capped)).not.toContain(key("t3"));
  expect(Object.keys(capped)).toContain(key("t4"));
});

it("stored text that this build did not write reads as no skips and never throws", () => {
  const good = stringifySkips(withSkip({}, ticket(1), 1));
  expect(Object.keys(parseSkips(good))).toHaveLength(1);
  const oldShape = '{"version":1,"entries":{"[\\"ticket\\",\\"t1\\"]":{"fingerprint":"f","at":1}}}';
  for (const raw of [null, "", "garbage", "[]", "7", '{"[\\"ticket\\",\\"t1\\"]":"old"}', oldShape, '{"version":2,"entries":{}}', '{"version":1,"entries":[]}', '{"version":1}'])
    expect(parseSkips(raw)).toEqual({});
  // A bad entry is dropped and the good ones stay.
  const entry = (extra = "") => `{"marks":{"proposal":null,"messages":{},"asks":{}${extra}},"at":1}`;
  const mixed = `{"version":1,"entries":{"[\\"ticket\\",\\"a\\"]":${entry()},"[\\"ticket\\",\\"b\\"]":{"marks":{"proposal":null,"messages":{"c":"x"},"asks":{}},"at":1},"nonsense":${entry()}}}`;
  expect(Object.keys(parseSkips(mixed))).toEqual([JSON.stringify(["ticket", "a"])]);
});

/** One browser tab: its own copy of the store, over storage that every tab shares, and a server that each test answers. */
async function openTab(storage: Map<string, string>, options: { blocked?: boolean; send?: (entries: ReviewSkipEntry[]) => Promise<unknown> } = {}) {
  const handlers: Array<(event: StorageEvent) => void> = [];
  const blocked = () => { if (options.blocked) throw new Error("blocked"); };
  vi.stubGlobal("window", {
    localStorage: {
      get length() { return storage.size; },
      key: (index: number) => [...storage.keys()][index] ?? null,
      getItem: (key: string) => { blocked(); return storage.get(key) ?? null; },
      setItem: (key: string, value: string) => { blocked(); storage.set(key, value); },
      removeItem: (key: string) => { blocked(); storage.delete(key); },
    },
    addEventListener: (_type: string, handler: (event: StorageEvent) => void) => handlers.push(handler),
  });
  vi.resetModules();
  const sent: ReviewSkipEntry[][] = [];
  vi.doMock("../src/lib/mutate", () => ({
    mutateJson: async (_path: string, request: { body: { entries: ReviewSkipEntry[] } }) => {
      sent.push(request.body.entries);
      return { entries: await (options.send ?? (async entries => entries))(request.body.entries) };
    },
  }));
  const { reviewSkips } = await import("../src/lib/review/skipStore.svelte");
  const names = (list: SkipList) => Object.keys(list).map(entry => (JSON.parse(entry) as string[])[1]).sort();
  return { store: reviewSkips, sent, ids: (scope: string) => names(reviewSkips.list(scope)), hear: (storageKey: string, newValue: string | null) => handlers.forEach(handler => handler({ key: storageKey, newValue } as StorageEvent)) };
}
const UNSENT = "panels:review-skips-unsent:server-1";
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const wire = (id: string, at = 1, whole = true): ReviewSkipEntry => ({ kind: "ticket", id, marks: { proposal: null, messages: {}, asks: {} }, at, whole });

// Distinct risk: the server, web and iPhone each hold the skip rule. These shared cases keep this copy equal to the others.
const ruleCases = (skipRuleCases as unknown as { cases: { name: string; skips: SkipMarks[]; cards: { marks: SkipMarks; skipped: boolean }[] }[] }).cases;
it.each(ruleCases.map(value => [value.name, value] as const))("skip rule: %s", (_name, value) => {
  for (const order of [value.skips, [...value.skips].reverse()]) {
    const list = order.reduce<SkipList>((held, marks, index) => mergeSkips(held, { key: { marks, at: index + 1, whole: true } }), {});
    for (const card of value.cards) expect(Boolean(list.key) && !showsNewer(list.key!.marks, card.marks)).toBe(card.skipped);
  }
});

it("a skip shows at once, goes to the server, and leaves the unsent skips once the server has it", async () => {
  const storage = new Map<string, string>();
  const tab = await openTab(storage);
  tab.store.skip("server-1", ticket(1, [], "x"));
  expect(tab.ids("server-1")).toEqual(["x"]);
  expect(storage.has(UNSENT)).toBe(true);
  await settle();
  expect(tab.sent.map(entries => entries.map(entry => entry.id))).toEqual([["x"]]);
  expect(storage.has(UNSENT)).toBe(false);
  expect(tab.ids("server-1")).toEqual(["x"]);
});

it("the list kept on this browser before skips were shared is sent once, and removed only then", async () => {
  const storage = new Map([["panels:review-skipped:server-1", stringifySkips(withSkip({}, ticket(1, [], "old"), 5))]]);
  const tab = await openTab(storage);
  expect(tab.ids("server-1")).toEqual(["old"]);
  expect(storage.has("panels:review-skipped:server-1")).toBe(false);
  expect(Object.keys(parseSkips(storage.get(UNSENT)!))).toEqual([JSON.stringify(["ticket", "old"])]);
  expect(tab.store.ready("server-1")).toBe(false);
  // Review hands over the server's list: another device skipped "other". The old list goes out after it.
  tab.store.received("server-1", [wire("other")]);
  expect(tab.store.ready("server-1")).toBe(true);
  expect(tab.ids("server-1")).toEqual(["old", "other"]);
  await settle();
  expect(tab.sent.map(entries => entries.map(entry => entry.id))).toEqual([["old"]]);
  expect(storage.has(UNSENT)).toBe(false);
});

it("a skip made offline is kept and sent again until the server takes it; a refused skip is dropped", async () => {
  vi.useFakeTimers();
  try {
    let online = false;
    const storage = new Map<string, string>();
    const tab = await openTab(storage, { send: async entries => { if (!online) throw new (await import("../src/lib/api")).PlannerFetchError("offline", "network"); return entries; } });
    tab.store.skip("server-1", ticket(1, [], "x"));
    await vi.advanceTimersByTimeAsync(0);
    expect(storage.has(UNSENT)).toBe(true);
    expect(tab.ids("server-1")).toEqual(["x"]);
    online = true;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(tab.sent).toHaveLength(2);
    expect(storage.has(UNSENT)).toBe(false);
  } finally { vi.useRealTimers(); }
  const storage = new Map<string, string>();
  const refused = await openTab(storage, { send: async () => { throw new (await import("../src/lib/api")).PlannerFetchError("invalid skip", "validation"); } });
  refused.store.skip("server-1", ticket(1, [], "x"));
  await settle();
  expect(storage.has(UNSENT)).toBe(false);
});

it("a skip from another device arrives with the server's list, and the skips of entries that left go with it", async () => {
  const tab = await openTab(new Map());
  tab.store.received("server-1", [wire("a"), wire("b")]);
  expect(tab.ids("server-1")).toEqual(["a", "b"]);
  const before = tab.store.list("server-1");
  tab.store.received("server-1", [wire("a"), wire("b")]);
  // The same list again changes nothing, so nothing redraws.
  expect(tab.store.list("server-1")).toBe(before);
  tab.store.received("server-1", [wire("a")]);
  expect(tab.ids("server-1")).toEqual(["a"]);
  // A server whose list cannot be read still lets Review check the skips it has.
  const other = await openTab(new Map());
  other.store.unreadable("server-1");
  expect(other.store.ready("server-1")).toBe(true);
});

it("an entry the iPhone skipped only in part counts when its card is loaded and new, and not when it is not loaded", async () => {
  const partly: SkipList = skipsFromWire([{ kind: "ticket", id: "t1", marks: { proposal: { identity: "p", order: [1, 1] }, messages: {}, asks: {} }, at: 1, whole: false }]);
  expect(isSkipped(partly, ticket(1, [message("c1", 10)]))).toBe(false);
  expect(skipHistoryKeys(applyingSkips(partly, []))).toEqual([]);
  expect(skipHistoryKeys(applyingSkips(withSkip({}, ticket(1), 1), [])).map(key => key.id)).toEqual(["t1"]);
});

it("two tabs share the unsent skips, and servers are kept apart", async () => {
  const storage = new Map<string, string>();
  const a = await openTab(storage, { send: () => new Promise(() => {}) });
  a.store.skip("server-1", ticket(1, [], "x"));
  const b = await openTab(storage, { send: () => new Promise(() => {}) });
  expect(b.ids("server-1")).toEqual(["x"]);
  expect(b.ids("server-2")).toEqual([]);
  b.store.skip("server-1", ticket(1, [], "y"));
  a.hear(UNSENT, storage.get(UNSENT)!);
  expect(a.ids("server-1")).toEqual(["x", "y"]);
});

it("blocked storage leaves the skips in the page for the visit", async () => {
  const tab = await openTab(new Map(), { blocked: true, send: () => new Promise(() => {}) });
  tab.store.skip("server-1", ticket(1, [], "x"));
  expect(tab.ids("server-1")).toEqual(["x"]);
});

it("unsent skips of servers abandoned long ago are removed", async () => {
  const old = Date.now() - 60 * 24 * 60 * 60 * 1000;
  const abandoned = stringifySkips({ [JSON.stringify(["ticket", "q"])]: { marks: { proposal: null, messages: {}, asks: {} }, at: old, whole: true } });
  const recent = stringifySkips(withSkip({}, ticket(1, [], "r"), Date.now()));
  const storage = new Map([["panels:review-skips-unsent:server-old", abandoned], ["panels:review-skipped:server-older", abandoned], ["panels:review-skips-unsent:server-live", recent]]);
  const tab = await openTab(storage);
  expect(tab.ids("server-1")).toEqual([]);
  expect(storage.has("panels:review-skips-unsent:server-old")).toBe(false);
  expect(storage.has("panels:review-skipped:server-older")).toBe(false);
  expect(storage.has("panels:review-skips-unsent:server-live")).toBe(true);
});

it("the skips whose cards the page has not loaded are named, so the tail of the queue is read for exactly those", () => {
  const list = withSkip(withSkip({}, ticket(1, [], "near"), 1), ticket(1, [], "far"), 2);
  expect(unloadedSkipKeys(list, new Set([JSON.stringify(["ticket", "near"])]))).toEqual([{ kind: "ticket", id: "far" }]);
  expect(unloadedSkipKeys(list, new Set([JSON.stringify(["ticket", "near"]), JSON.stringify(["ticket", "far"])]))).toEqual([]);
});

it("the check of the skips gives up after its wait, counted from the first queue read, with the cohort the page knows by then", async () => {
  vi.useFakeTimers();
  try {
    const { createEntryCheck } = await import("../src/lib/review/entryCheck");
    const settled: unknown[][] = [];
    const known = [{ kind: "ticket" as const, id: "known" }];
    const check = createEntryCheck({ waitMs: 3000, knownCohort: () => known, settle: cohort => settled.push(cohort) });
    // Nothing is read yet: the wait has not begun, however long the page has been open.
    vi.advanceTimersByTime(60_000);
    expect(settled).toEqual([]);
    check.started();
    check.started();
    vi.advanceTimersByTime(2999);
    expect(settled).toEqual([]);
    vi.advanceTimersByTime(1);
    // The wait ran out: the page does not keep an empty cohort, and the check settles once.
    expect(settled).toEqual([known]);
    check.finish([]);
    expect(settled).toHaveLength(1);

    // A check that finishes in time cancels its wait.
    const early = createEntryCheck({ waitMs: 3000, knownCohort: () => known, settle: cohort => settled.push(cohort) });
    early.started();
    early.finish([{ kind: "ticket", id: "checked" }]);
    vi.advanceTimersByTime(10_000);
    expect(settled).toEqual([known, [{ kind: "ticket", id: "checked" }]]);
  } finally { vi.useRealTimers(); }
});
