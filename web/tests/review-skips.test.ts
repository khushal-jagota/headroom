import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  limitSkips,
  parseSkips,
  skipKey,
  SKIP_LIMIT,
  stringifySkips,
  type SkipList,
} from '../src/lib/review/skips';
import {
  messageAnsweredLocally,
  projectWebReviewQueue,
  skipShownByQueue,
  type LocalReviewMasks,
} from '../src/lib/review/queue';
import type { ReviewSkipEntry, ReviewSkipMarks } from '../../server/review_skips/contracts';
import type { ReviewQueueResponse } from '../../server/navigation/views/review_queue_contracts';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.doUnmock('../src/lib/mutate');
});

const emptyMarks = (overrides: Partial<ReviewSkipMarks> = {}): ReviewSkipMarks => ({
  proposal: null,
  messages: {},
  asks: {},
  ...overrides,
});

const skipEntry = (
  id: string,
  at = 1,
  marks: ReviewSkipMarks = emptyMarks(),
  kind: 'ticket' | 'conversation' = 'ticket',
): ReviewSkipEntry => ({ kind, id, marks, at, whole: true });

const emptyMasks = (overrides: Partial<LocalReviewMasks> = {}): LocalReviewMasks => ({
  decidedProposals: {},
  readMessages: {},
  answeredAsks: {},
  pendingSkips: {},
  ...overrides,
});

/** One browser tab: its own store over shared storage and a controllable server response. */
async function openTab(
  storage: Map<string, string>,
  options: { blocked?: boolean; send?: (entries: ReviewSkipEntry[]) => Promise<unknown> } = {},
) {
  const handlers: Array<(event: StorageEvent) => void> = [];
  const blocked = () => {
    if (options.blocked) throw new Error('blocked');
  };
  vi.stubGlobal('window', {
    localStorage: {
      get length() {
        return storage.size;
      },
      key: (index: number) => [...storage.keys()][index] ?? null,
      getItem: (key: string) => {
        blocked();
        return storage.get(key) ?? null;
      },
      setItem: (key: string, value: string) => {
        blocked();
        storage.set(key, value);
      },
      removeItem: (key: string) => {
        blocked();
        storage.delete(key);
      },
    },
    addEventListener: (_type: string, handler: (event: StorageEvent) => void) =>
      handlers.push(handler),
  });
  vi.resetModules();
  const sent: ReviewSkipEntry[][] = [];
  vi.doMock('../src/lib/mutate', () => ({
    mutateJson: async (_path: string, request: { body: { entries: ReviewSkipEntry[] } }) => {
      sent.push(request.body.entries);
      return { entries: await (options.send ?? (async (entries) => entries))(request.body.entries) };
    },
  }));
  const { reviewSkips } = await import('../src/lib/review/skipStore.svelte');
  const names = (list: SkipList) =>
    Object.values(list)
      .map((entry) => entry.id)
      .sort();
  return {
    store: reviewSkips,
    sent,
    pendingIds: (scope: string) => names(reviewSkips.pending(scope)),
    hear: (storageKey: string, newValue: string | null) =>
      handlers.forEach((handler) => handler({ key: storageKey, newValue } as StorageEvent)),
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('unsent review skip buffer', () => {
  it('keeps at most SKIP_LIMIT newest unsent skips', () => {
    const list: SkipList = {};
    for (let index = 0; index < SKIP_LIMIT + 3; index += 1) {
      const id = `t${index}`;
      list[skipKey({ kind: 'ticket', id })] = skipEntry(id, index);
    }
    const capped = limitSkips(list);
    expect(Object.keys(capped)).toHaveLength(SKIP_LIMIT);
    expect(capped[skipKey({ kind: 'ticket', id: 't0' })]).toBeUndefined();
    expect(capped[skipKey({ kind: 'ticket', id: `t${SKIP_LIMIT + 2}` })]).toBeDefined();
  });

  it('reads invalid stored text as empty and drops only malformed entries', () => {
    const valid: SkipList = { [skipKey({ kind: 'ticket', id: 't1' })]: skipEntry('t1', 1) };
    expect(Object.keys(parseSkips(stringifySkips(valid)))).toHaveLength(1);
    const oldShape =
      '{"version":1,"entries":{"[\\"ticket\\",\\"t1\\"]":{"fingerprint":"f","at":1}}}';
    for (const raw of [
      null,
      '',
      'garbage',
      '[]',
      '7',
      oldShape,
      '{"version":2,"entries":{}}',
      '{"version":1,"entries":[]}',
      '{"version":1}',
    ]) {
      expect(parseSkips(raw)).toEqual({});
    }
    const entry = '{"marks":{"proposal":null,"messages":{},"asks":{}},"at":1}';
    const mixed = `{"version":1,"entries":{"[\\"ticket\\",\\"a\\"]":${entry},"[\\"ticket\\",\\"b\\"]":{"marks":{"proposal":null,"messages":{"c":"x"},"asks":{}},"at":1},"nonsense":${entry}}}`;
    expect(Object.keys(parseSkips(mixed))).toEqual([JSON.stringify(['ticket', 'a'])]);
  });

  it('sends a skip to the server and removes it from unsent storage once accepted', async () => {
    const storage = new Map<string, string>();
    const tab = await openTab(storage);
    tab.store.skip('server-1', { kind: 'ticket', id: 'x', marks: emptyMarks() });
    expect(tab.pendingIds('server-1')).toEqual(['x']);
    expect(storage.size).toBeGreaterThan(0);
    await settle();
    expect(tab.sent.map((entries) => entries.map((entry) => entry.id))).toEqual([['x']]);
    expect(storage.size).toBe(0);
    expect(tab.pendingIds('server-1')).toEqual([]);
    // Distinct risk: between the server's answer and the next queue read, the card counted as new.
    // The accepted skip stays in the mask until a queue read shows it.
    expect(Object.keys(tab.store.mask('server-1'))).toEqual([skipKey({ kind: 'ticket', id: 'x' })]);
    tab.store.settle('server-1', () => false);
    expect(Object.keys(tab.store.mask('server-1'))).toHaveLength(1);
    tab.store.settle('server-1', () => true);
    expect(tab.store.mask('server-1')).toEqual({});
  });

  it('retries an offline skip until accepted and drops a server-refused skip', async () => {
    vi.useFakeTimers();
    try {
      let online = false;
      const storage = new Map<string, string>();
      const tab = await openTab(storage, {
        send: async (entries) => {
          if (!online)
            throw new (await import('../src/lib/api')).PlannerFetchError('offline', 'network');
          return entries;
        },
      });
      tab.store.skip('server-1', { kind: 'ticket', id: 'x', marks: emptyMarks() });
      // Distinct risk: a Manager's message and ask are two cards of one entry. Skipped while
      // offline, the second skip must merge with the first, or the message skip is lost.
      tab.store.skip('server-1', { kind: 'conversation', id: 'c', marks: emptyMarks({ messages: { c: 4 } }) });
      tab.store.skip('server-1', { kind: 'conversation', id: 'c', marks: emptyMarks({ asks: { c: 9 } }) });
      await vi.advanceTimersByTimeAsync(0);
      expect(storage.size).toBeGreaterThan(0);
      expect(tab.pendingIds('server-1').sort()).toEqual(['c', 'x']);
      online = true;
      await vi.advanceTimersByTimeAsync(2_000);
      expect(tab.sent.at(-1)!.find((entry) => entry.id === 'c')!.marks).toEqual(
        emptyMarks({ messages: { c: 4 }, asks: { c: 9 } }),
      );
      expect(storage.size).toBe(0);
      expect(tab.pendingIds('server-1')).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
    const storage = new Map<string, string>();
    const refused = await openTab(storage, {
      send: async () => {
        throw new (await import('../src/lib/api')).PlannerFetchError('invalid skip', 'validation');
      },
    });
    refused.store.skip('server-1', { kind: 'ticket', id: 'x', marks: emptyMarks() });
    await settle();
    expect(storage.size).toBe(0);
    expect(refused.pendingIds('server-1')).toEqual([]);
  });

  it('keeps offline skips across tabs and reloads, isolated by server', async () => {
    const offline = { send: () => new Promise<never>(() => {}) };
    const x = { kind: 'ticket', id: 'x', marks: emptyMarks({ messages: { cx: 5 } }) } as const;
    const y = { kind: 'ticket', id: 'y', marks: emptyMarks({ messages: { cy: 8 } }) } as const;
    for (const bothOpen of [false, true]) {
      const storage = new Map<string, string>();
      const a = await openTab(storage, offline);
      expect(a.pendingIds('server-1')).toEqual([]);
      if (!bothOpen) a.store.skip('server-1', x);
      const b = await openTab(storage, offline);
      // Without a storage event, an already open tab still sees the initial empty list.
      expect(b.pendingIds('server-1')).toEqual(bothOpen ? [] : ['x']);
      if (bothOpen) a.store.skip('server-1', x);
      b.store.skip('server-1', y);

      if (!bothOpen) {
        for (const [key, value] of storage) a.hear(key, value);
        expect(a.pendingIds('server-1')).toEqual(['x', 'y']);
      }

      const reloaded = await openTab(storage);
      expect(reloaded.pendingIds('server-2')).toEqual([]);
      reloaded.store.flush('server-1');
      await settle();
      expect(reloaded.sent.flat()).toMatchObject([x, y]);
      expect(reloaded.pendingIds('server-1')).toEqual([]);
      expect(reloaded.store.mask('server-1')).toMatchObject({ [skipKey(x)]: x, [skipKey(y)]: y });
      expect(storage.size).toBe(0);
    }

    const blockedTab = await openTab(new Map(), { ...offline, blocked: true });
    blockedTab.store.skip('server-1', x);
    expect(blockedTab.pendingIds('server-1')).toEqual(['x']);

    const old = Date.now() - 60 * 24 * 60 * 60 * 1000;
    const abandoned = stringifySkips({
      [skipKey({ kind: 'ticket', id: 'q' })]: skipEntry('q', old),
    });
    const recent = stringifySkips({
      [skipKey({ kind: 'ticket', id: 'r' })]: skipEntry('r', Date.now()),
    });
    const cleanupStorage = new Map([
      ['panels:review-skips-unsent:server-old', abandoned],
      ['panels:review-skips-unsent:server-live', recent],
    ]);
    const cleaner = await openTab(cleanupStorage);
    expect(cleaner.pendingIds('server-1')).toEqual([]);
    expect(cleanupStorage.has('panels:review-skips-unsent:server-old')).toBe(false);
    expect(cleanupStorage.has('panels:review-skips-unsent:server-live')).toBe(true);
    // An older send must not clear a skip that another tab advanced before the answer.
    // Start with a skip saved by the previous version, then reload after the upgrade.
    expect(cleaner.pendingIds('server-live')).toEqual(['r']);
    const sender = await openTab(cleanupStorage);
    const later = await openTab(cleanupStorage, offline);
    sender.store.flush('server-live');
    const updated = { ...x, id: 'r' };
    later.store.skip('server-live', updated);
    await settle();
    const retry = await openTab(cleanupStorage);
    retry.store.flush('server-live');
    expect(sender.sent.flat().map((entry) => entry.id)).toEqual(['r']);
    expect(retry.sent.flat()).toMatchObject([updated]);
    await settle();
    expect(cleanupStorage.size).toBe(0);
  });
});

describe('projectWebReviewQueue', () => {
  // Distinct risk: a local read/reply mask with a null server sequence previously treated `null` as
  // covered and hid newer unread messages until a reload.
  it('never hides a message with null latest_sequence behind a local read mask', () => {
    expect(messageAnsweredLocally({ conversation_id: 'c1', latest_sequence: null }, { c1: 10 })).toBe(
      false,
    );
    expect(messageAnsweredLocally({ conversation_id: 'c1', latest_sequence: 10 }, { c1: 10 })).toBe(
      true,
    );
    expect(messageAnsweredLocally({ conversation_id: 'c1', latest_sequence: 11 }, { c1: 10 })).toBe(
      false,
    );
  });

  // Distinct risk: server-owned queue responses drive skipped flags, counts, and immediate drops
  // when another tab/device handles an item, while failing closed when unavailable.
  it('projects server skipped flags, drops handled entries immediately, respects unsent skips, and fails closed', () => {
    expect(projectWebReviewQueue(undefined, emptyMasks())).toMatchObject({
      available: false,
      cards: [],
      summary: null,
    });
    const unavailable: ReviewQueueResponse = {
      available: false,
      installation_id: null,
      entries: [],
      counts: null,
    };
    expect(projectWebReviewQueue(unavailable, emptyMasks())).toMatchObject({
      available: false,
      cards: [],
      summary: null,
    });

    const proposalIdentity = JSON.stringify(['t1', 'brief', 'brief', 100, 1]);
    const ticketMark = emptyMarks({
      proposal: { identity: proposalIdentity, order: [100, 1] },
      messages: { c1: 5 },
    });
    const messageMark = emptyMarks({ messages: { c2: 8 } });
    const response: Extract<ReviewQueueResponse, { available: true }> = {
      available: true,
      installation_id: 'server-1',
      entries: [
        {
          kind: 'ticket',
          id: 't1',
          title: 'Ticket 1',
          stage: 'needs_brief',
          project_id: 'project_a',
          waiting_since: 100,
          skipped: false,
          skip_mark: ticketMark,
          proposal: {
            ticket_id: 't1',
            field: 'brief',
            title: 'Ticket 1',
            waiting_since: 100,
            proposal_field: 'brief',
            proposal_id: 1,
            identity: proposalIdentity,
            skipped: false,
            skip_mark: emptyMarks({ proposal: { identity: proposalIdentity, order: [100, 1] } }),
          },
          messages: [
            {
              conversation_id: 'c1',
              address_id: 'addr-1',
              address_current: true,
              owner_kind: 'ticket',
              owner_id: 't1',
              title: 'Ticket 1',
              waiting_since: 110,
              latest_sequence: 5,
              owner_read_through_sequence: 0,
              recap: 'Recap',
              recap_reference: null,
              skipped: false,
              skip_mark: emptyMarks({ messages: { c1: 5 } }),
            },
          ],
          ask: null,
        },
        {
          kind: 'conversation',
          id: 'c2',
          address_id: 'addr-2',
          owner_kind: 'manager',
          owner_id: 'm1',
          project_id: 'project_b',
          title: 'Manager 1',
          waiting_since: 200,
          skipped: true,
          skip_mark: messageMark,
          message: {
            conversation_id: 'c2',
            address_id: 'addr-2',
            address_current: true,
            owner_kind: 'manager',
            owner_id: 'm1',
            title: 'Manager 1',
            waiting_since: 200,
            latest_sequence: 8,
            owner_read_through_sequence: 0,
            recap: '',
            recap_reference: null,
            skipped: true,
            skip_mark: messageMark,
          },
          ask: null,
        },
      ],
      counts: { new_entries: 1, skipped_entries: 1, new_cards: 2, skipped_cards: 1 },
    };

    const initial = projectWebReviewQueue(response, emptyMasks());
    expect(initial.available).toBe(true);
    expect(initial.summary).toEqual({ new: 1, skipped: 1 });
    // Each card carries its project for the seams: a Ticket's own, a conversation's from its entry.
    expect(initial.cards.map((card) => [card.key, card.skipped, card.project_id])).toEqual([
      ['ticket:t1', false, 'project_a'],
      ['message:c2', true, 'project_b'],
    ]);

    // An unsent local skip marks the exact server-stamped entry skipped before the server accepts it.
    const wholeSkip = skipEntry('t1', 1, ticketMark);
    const pendingWhole = emptyMasks({ pendingSkips: { [skipKey(wholeSkip)]: wholeSkip } });
    const withPendingSkip = projectWebReviewQueue(response, pendingWhole);
    expect(withPendingSkip.summary).toEqual({ new: 0, skipped: 2 });
    expect(withPendingSkip.cards[0].skipped).toBe(true);
    // An accepted skip is still needed while the queue shows t1 new with the same marks, and not
    // once the server marks it skipped or it left Review.
    expect(skipShownByQueue(response, wholeSkip)).toBe(false);
    const ticket = response.entries[0];
    if (ticket.kind !== 'ticket' || !ticket.proposal) throw new Error('Expected a proposal');
    const message = ticket.messages[0];
    const skippedMessage = { ...message, skipped: true };
    const caughtUp = {
      ...ticket,
      skipped: true,
      proposal: { ...ticket.proposal, skipped: true },
      messages: [skippedMessage],
    };
    expect(skipShownByQueue({ ...response, entries: [caughtUp] }, wholeSkip)).toBe(true);
    expect(skipShownByQueue({ ...response, entries: [response.entries[1]] }, wholeSkip)).toBe(true);

    // A new proposal brings back a skipped message. Deciding it leaves that message unread.
    const mixed = { ...ticket, messages: [skippedMessage] };
    const beforeRefresh = { ...response, entries: [mixed] };
    const decidedProposals = { [proposalIdentity]: true };
    expect(projectWebReviewQueue(beforeRefresh, emptyMasks()).summary).toEqual({ new: 1, skipped: 0 });
    const decided = projectWebReviewQueue(beforeRefresh, emptyMasks({ decidedProposals }));
    expect(decided.summary).toEqual({ new: 0, skipped: 1 });
    expect(decided.cards[0]).toMatchObject({
      key: 'ticket:t1', skipped: true, item: { proposal: null, messages: [{ latest_sequence: 5 }] },
    });
    const refreshed = { ...mixed, proposal: null, skipped: true, skip_mark: message.skip_mark };
    expect(projectWebReviewQueue({ ...response, entries: [refreshed] }, emptyMasks()).summary)
      .toEqual(decided.summary);

    // The local skip covers the message alone, even while the server still shows both parts new.
    const messageSkip = skipEntry('t1', 1, message.skip_mark);
    const pending = emptyMasks({ decidedProposals, pendingSkips: { [skipKey(messageSkip)]: messageSkip } });
    expect(skipShownByQueue(response, messageSkip)).toBe(false);
    expect(skipShownByQueue(beforeRefresh, messageSkip)).toBe(true);
    expect(projectWebReviewQueue({ ...response, entries: [ticket] }, pending).summary).toEqual(decided.summary);

    // Advance the actual message and its skip mark together.
    const newerMessage = { ...message, latest_sequence: 6, skip_mark: emptyMarks({ messages: { c1: 6 } }) };
    const newer = { ...ticket, messages: [newerMessage], skip_mark: { ...ticketMark, messages: { c1: 6 } } };
    const newerQueue = { ...response, entries: [newer] };
    expect(projectWebReviewQueue(newerQueue, pendingWhole).summary).toEqual({ new: 1, skipped: 0 });
    expect(projectWebReviewQueue(newerQueue, pending).summary).toEqual({ new: 1, skipped: 0 });

    // Local masks remove only the handled parts (and drop the whole card when all parts are handled).
    const locallyHandled = projectWebReviewQueue(
      response,
      emptyMasks({
        decidedProposals: { [proposalIdentity]: true },
        readMessages: { c1: 5 },
      }),
    );
    expect(locallyHandled.cards.map((card) => card.key)).toEqual(['message:c2']);
    expect(locallyHandled.summary).toEqual({ new: 0, skipped: 1 });
  });
});
