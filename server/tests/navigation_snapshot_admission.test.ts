import Fastify from 'fastify';
import { expect, test } from 'vitest';
import { advance, create, fixture, propose } from './ticket_fixture.ts';
import { SignalPublicationCoordinator } from '../conversation/publication/coordinator.ts';
import { createSignalNavigationRuntime } from '../navigation/index.ts';
import { registerArea } from '../core/authority/register.ts';
import { loadConfig } from '../core/config.ts';
import { buildClock } from '../core/clock.ts';
import type { CurrentViewSnapshot } from '../../web/src/lib/navigation/contracts.ts';
import { review_body } from '../navigation/views/review_cards.ts';
import { read_review_cards } from '../notifications/live_activity.ts';
import type { ReviewSkipEntry } from '../review_skips/contracts.ts';
import { write_review_skips } from '../review_skips/data.ts';

const view = encodeURIComponent(
  JSON.stringify({
    projection_version: 7,
    scope_generation: 1,
    locale: 'en-US',
    selected: { kind: 'chief', id: 'chief' },
    selected_conversation_id: null,
    review_conversation_ids: [],
    review_skipped_keys: [],
    review_priority_keys: [],
    windows: [],
  }),
);
const snapshotPath = `/api/navigation/view/snapshot?view=${view}`;

async function setup(
  asking = false,
  events: Array<[number, string, object]> = [],
  ticketEvents: Array<[number, string, object]> | null = null,
  keyRequest: object | null = null,
) {
  let producer: SignalPublicationCoordinator | undefined;
  let navigation: ReturnType<typeof createSignalNavigationRuntime> | undefined;
  let attached = false;
  const database = fixture({
    commitSteps: [
      (tx) => producer?.finalize_signal(tx),
      (tx) => {
        if (attached) navigation!.navigationCommitStep(tx);
      },
    ],
  });
  database.write((tx) => {
    tx.run("INSERT INTO navigation_meta VALUES(1,'source',7,'view-epoch',0)");
    tx.run('INSERT INTO chief_page(singleton) VALUES(1)');
    tx.run(`INSERT INTO conversations
      (conversation_id,backend_key,model,workspace_folder,access,created_at)
      VALUES('actual','codex','fixture','/synthetic','full',0)`);
    tx.run("INSERT INTO agents(agent_key,conversation_id) VALUES('chief_of_staff','actual')");
    for (const [sequence, kind, payload] of events)
      tx.run(
        "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) VALUES('actual',?,?,?,0)",
        [sequence, kind, JSON.stringify(payload)],
      );
    if (keyRequest)
      tx.run("INSERT INTO credential_requests VALUES(?,'actual','chief','chief','{}',?,7,7)", [
        (keyRequest as { request_id: string }).request_id,
        JSON.stringify(keyRequest),
      ]);
  });
  // A Ticket whose own conversation waits on an ask, for the Review member keyed by the Ticket.
  let ticketId: string | null = null;
  if (ticketEvents) {
    ticketId = create(database).id;
    database.write((tx) => {
      tx.run(`INSERT INTO conversations
        (conversation_id,backend_key,model,workspace_folder,access,created_at)
        VALUES('ticket-conversation','codex','fixture','/synthetic','full',0)`);
      tx.run("UPDATE tickets SET conversation_id='ticket-conversation' WHERE id=?", [ticketId]);
      for (const [sequence, kind, payload] of ticketEvents)
        tx.run(
          "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) VALUES('ticket-conversation',?,?,?,0)",
          [sequence, kind, JSON.stringify(payload)],
        );
    });
  }
  producer = new SignalPublicationCoordinator({ database, require_runtime_ownership: () => {} });
  producer.bind_runtime(() =>
    asking
      ? { pending_permission_ask_ids: new Set(['ask']), pending_user_input_questions: new Map() }
      : null,
  );
  producer.initialize();
  navigation = createSignalNavigationRuntime(producer);
  navigation.attach();
  attached = true;
  const app = Fastify({ forceCloseConnections: true });
  let revokeSnapshot = false;
  app.addHook('onSend', async (_request, _reply, payload) => {
    if (revokeSnapshot) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      producer!.invalidate('shutdown');
    }
    return payload;
  });
  const config = loadConfig(undefined, { PLAN_TEST_MODE: '1' });
  registerArea(
    app,
    { prefix: '/api/navigation/view', routes: navigation.routes },
    {
      database,
      config,
      clock: buildClock(config),
      signalAuthority: producer,
    },
  );
  await app.ready();
  await navigation.start();
  return {
    app,
    database,
    ticketId,
    producer,
    navigation,
    revokeSnapshot: () => {
      revokeSnapshot = true;
    },
  };
}

// Distinct gap: ordinary requests cannot force revocation inside an asynchronous
// send hook. Reuse the original Fastify proof with the real producer, attachment,
// navigation installer, view rebuild, and routes. No separate server host runs.
test('navigation_snapshot_admission', async () => {
  const f = await setup();
  try {
    const current = await f.app.inject(snapshotPath);
    expect(current.statusCode).toBe(200);
    expect(current.json()).toMatchObject({
      event: 'snapshot',
      mode: 'current',
      content: {
        records: expect.arrayContaining([
          expect.objectContaining({ kind: 'conversation', id: 'actual' }),
        ]),
      },
    });
    f.revokeSnapshot();
    const response = await f.app.inject(snapshotPath);
    expect(response.statusCode).toBe(503);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({ detail: 'navigation publication is not ready' });
  } finally {
    await f.app.close();
    f.navigation.close();
  }
});

// Distinct gap: nothing admitted an ask to the Review queue before. Only the real projection
// can show that it holds the Chief's card, keeps the unread list as it was, and drops the card
// when the ask is gone. Reuses this fixture: no Ticket, browser or second host.
test('a Chief with an open ask joins Review and not the unread list', async () => {
  const snapshot = async (f: Awaited<ReturnType<typeof setup>>, section: 'review' | 'unread') => {
    const request = encodeURIComponent(
      JSON.stringify({
        projection_version: 7,
        scope_generation: 1,
        locale: 'en-US',
        selected: { kind: 'chief', id: 'chief' },
        selected_conversation_id: null,
        review_conversation_ids: [],
        review_skipped_keys: [],
        review_priority_keys: [],
        windows: [
          {
            section,
            owner: null,
            group: 'all',
            child_filter: 'all',
            anchor: null,
            direction: 'after',
            limit: 30,
          },
        ],
      }),
    );
    const response = await f.app.inject(`/api/navigation/view/snapshot?view=${request}`);
    expect(response.statusCode).toBe(200);
    return response.json() as CurrentViewSnapshot;
  };
  const members = async (f: Awaited<ReturnType<typeof setup>>, section: 'review' | 'unread') =>
    ((await snapshot(f, section)).content.windows[0]?.members ?? []).map(
      (key) => `${key.kind}:${key.id}`,
    );
  const conversation = async (f: Awaited<ReturnType<typeof setup>>) =>
    (await snapshot(f, 'review')).content.records.find(
      (record) => record.kind === 'conversation' && record.id === 'actual',
    )?.value;
  const permission = (detail: string) => ({
    ask_id: 'ask',
    title: 'Run a command',
    detail,
    options: [{ option_id: 'allow', label: 'Allow', option_kind: 'allow_once' }],
  });
  const events = (detail: string): Array<[number, string, object]> => [
    [1, 'message_to_owner', { text: 'Done' }],
    [2, 'permission_asked', permission(detail)],
    [3, 'tool_call_started', {}],
  ];
  const asking = await setup(true);
  const quiet = await setup(false);
  const answerable = await setup(true, events('ls'));
  const answered = await setup(false, events('ls'));
  const oversized = await setup(true, events('x'.repeat(4096)));
  // A key request keeps the conversation waiting after its permission ask was answered.
  const superseded_events = (): Array<[number, string, object]> => [
    ...events('ls'),
    [4, 'permission_answered', { ask_id: 'ask', option_id: 'allow' }],
  ];
  const superseded = await setup(true, superseded_events());
  const keyRequest = {
    kind: 'credential_request',
    request_id: 'key',
    name: 'PROVIDER_KEY',
    provider: 'Provider',
    use: 'Read the measurement',
    auth_kind: 'bearer',
    header_name: null,
    help: null,
    help_url: null,
    replacement: null,
    state: 'pending',
    credential: null,
    delivery: null,
  };
  const keyed = await setup(false, superseded_events(), null, keyRequest);
  try {
    // Distinct risk: a key request waits with no turn, so the record alone must name it for its
    // Review card, and its own time orders the card, not the answered ask's.
    expect(await conversation(keyed)).toMatchObject({
      latest_ask_at: 7,
      pending_ask: { kind: 'credential_request', request: keyRequest },
    });
    // Distinct risk: an unloaded Review card offline has only the window. Its conversation record
    // must carry the read bound (the newest owner message, not the newest event) and the waiting
    // ask in the conversation route's shape, only while it waits, and never an ask over the cap.
    expect(await conversation(answerable)).toMatchObject({
      latest_owner_message_sequence: 1,
      pending_ask: { kind: 'permission', ...permission('ls') },
    });
    expect(await conversation(answered)).toMatchObject({
      latest_owner_message_sequence: 1,
      pending_ask: null,
    });
    expect(await conversation(oversized)).toMatchObject({ pending_ask: null });
    expect(await conversation(superseded)).toMatchObject({ pending_ask: null });
    // Outside the review window the record leaves the ask out of the view's budget. The Chief's
    // conversation is admitted with the Chief first, so the Review case above also proves that
    // the review window brings the ask back to a record admitted without it.
    const outside = (await answerable.app.inject(snapshotPath)).json() as CurrentViewSnapshot;
    const plain = outside.content.records.find(
      (record) => record.kind === 'conversation' && record.id === 'actual',
    )?.value;
    expect(plain).toMatchObject({ latest_owner_message_sequence: 1 });
    expect(plain).not.toHaveProperty('pending_ask');
    expect(await members(asking, 'review')).toHaveLength(1);
    expect(await members(asking, 'review')).toEqual([expect.stringMatching(/^address:/)]);
    expect(await members(asking, 'unread')).toEqual([]);
    expect(await members(quiet, 'review')).toEqual([]);
    // Distinct risk: GET /api/review rebuilt on this window must show the same ask-only card,
    // say why it waits, and refuse to read an unprojected index as an empty queue.
    expect(asking.database.read(review_body)).toMatchObject({
      available: true,
      total: 1,
      cards: [
        { kind: 'chief', id: 'chief', title: 'Chief of Staff', waits: ['question'], stage: null },
      ],
    });
    expect(quiet.database.read(review_body)).toEqual({ available: true, total: 0, cards: [] });
    expect(fixture().read(review_body)).toEqual({ available: false, total: null, cards: [] });
  } finally {
    await asking.app.close();
    asking.navigation.close();
    await quiet.app.close();
    quiet.navigation.close();
    for (const f of [answerable, answered, oversized, superseded, keyed]) {
      await f.app.close();
      f.navigation.close();
    }
  }
});

// Distinct gap: a Ticket's Review member is the Ticket. When an earlier admission already
// holds the Ticket (it is selected, or another window lists it first), Review must still
// reach its conversation, or the never-read Ask card has nothing to answer offline.
test('a Ticket admitted before Review still carries its waiting ask', async () => {
  const ask = {
    request_id: 'request-1',
    questions: [
      {
        question_id: 'colour',
        header: 'Colour',
        question: 'Which colour?',
        options: [{ label: 'Blue', description: 'Calm' }],
        multi_select: false,
        allow_other: false,
      },
    ],
  };
  const f = await setup(true, [], [[1, 'user_input_requested', ask]]);
  const window = (section: string, owner: object | null) => ({
    section,
    owner,
    group: 'all',
    child_filter: 'all',
    anchor: null,
    direction: 'after',
    limit: 30,
  });
  const pendingAsk = async (selected: object | null, windows: object[]) => {
    const request = encodeURIComponent(
      JSON.stringify({
        projection_version: 7,
        scope_generation: 1,
        locale: 'en-US',
        selected,
        selected_conversation_id: null,
        review_conversation_ids: [],
        review_skipped_keys: [],
        review_priority_keys: [],
        windows,
      }),
    );
    const response = await f.app.inject(`/api/navigation/view/snapshot?view=${request}`);
    expect(response.statusCode).toBe(200);
    const snapshot = response.json() as CurrentViewSnapshot;
    // Every window, the earlier one included, lists the Ticket.
    for (const listed of snapshot.content.windows)
      expect(listed.members).toContainEqual({ kind: 'ticket', id: f.ticketId });
    return (
      snapshot.content.records.find(
        (record) => record.kind === 'conversation' && record.id === 'ticket-conversation',
      )?.value as { pending_ask?: unknown } | undefined
    )?.pending_ask;
  };
  try {
    const review = window('review', null);
    const expected = { kind: 'user_input', ...ask };
    expect(await pendingAsk(null, [review])).toEqual(expected);
    expect(await pendingAsk({ kind: 'ticket', id: f.ticketId }, [review])).toEqual(expected);
    const rail = window('rail_tickets', { kind: 'chief', id: 'chief' });
    expect(await pendingAsk(null, [rail, review])).toEqual(expected);
  } finally {
    await f.app.close();
    f.navigation.close();
  }
});

// Distinct risk: the Review queue is a stored projection, so only the real projection can show
// that a parked proposal on a Ticket behind an unfinished blocker is left out of the queue and its
// count, and that finishing the blocker brings it in again. Reuses this fixture: no browser or
// second host. The Ticket read, the notification flag and the Review member share one blocker rule.
test('a parked proposal on a blocked Ticket joins Review only when its blocker is done', async () => {
  const f = await setup();
  try {
    const blocker = create(f.database, { title: 'Blocker' });
    const blocked = propose(
      f.database,
      create(f.database, {
        title: 'Blocked',
        settle_kickoff: false,
        stated_ceiling: 'needs_what_changes',
        blocked_by_ticket_ids: [blocker.id],
      }),
      'Success proposal',
    );
    expect(blocked.pending_proposal).not.toBeNull();
    expect(blocked.ticket_status).toBe('blocked');
    // The stored sidebar membership and count must change when the blocker finishes,
    // while the holder's page retains the Ticket throughout.
    const windows = ['rail_tickets', 'children'].map((section) => ({
      section,
      owner: { kind: 'chief', id: 'chief' },
      group: 'all',
      child_filter: section === 'children' ? 'active' : 'all',
      anchor: null,
      direction: 'after',
      limit: 30,
    }));
    const memberships = async () => {
      const request = encodeURIComponent(
        JSON.stringify({
          projection_version: 7,
          scope_generation: 1,
          locale: 'en-US',
          selected: null,
          selected_conversation_id: null,
          review_conversation_ids: [],
          review_skipped_keys: [],
          review_priority_keys: [],
          windows,
        }),
      );
      const response = await f.app.inject(`/api/navigation/view/snapshot?view=${request}`);
      expect(response.statusCode).toBe(200);
      return (response.json() as CurrentViewSnapshot).content.windows;
    };
    const before = await memberships();
    expect(before[0].total).toBe(1);
    expect(before[0].members).not.toContainEqual({ kind: 'ticket', id: blocked.id });
    expect(before[1].members).toContainEqual({ kind: 'ticket', id: blocked.id });
    expect(f.database.read(review_body)).toEqual({ available: true, total: 0, cards: [] });
    const flag = () =>
      f.database.read(
        (sql) =>
          sql.get<{ active: number }>(
            "SELECT active FROM notification_attention_state WHERE subject_id=? AND notification_type='awaiting_approval'",
            [blocked.id],
          )?.active,
      );
    expect(flag()).toBe(0);
    advance(f.database, blocker);
    const after = await memberships();
    expect(after[0].total).toBe(1);
    expect(after[0].members).toContainEqual({ kind: 'ticket', id: blocked.id });
    expect(after[1].members).toContainEqual({ kind: 'ticket', id: blocked.id });
    expect(f.database.read(review_body)).toMatchObject({
      available: true,
      total: 1,
      cards: [{ kind: 'ticket', id: blocked.id, waits: ['proposal'] }],
    });
    expect(flag()).toBe(1);
  } finally {
    await f.app.close();
    f.navigation.close();
  }
});

// Distinct risk: the Live Activity's count is read from this stored queue, so only the real
// projection shows that it holds one entry per card (a proposal and an ask are two) and that an
// unreadable queue reads as unknown, never as an empty one that would push "All clear.".
test('the Live Activity counts one entry per Review card and treats an unavailable queue as unknown', async () => {
  const f = await setup(true);
  try {
    const ticket = propose(
      f.database,
      create(f.database, {
        title: 'Parked',
        settle_kickoff: false,
        stated_ceiling: 'needs_what_changes',
      }),
      'Success proposal',
    );
    const cards = f.database.read(read_review_cards);
    expect(cards).toHaveLength(2);
    expect(cards).toEqual(
      expect.arrayContaining([
        { key: `ticket:${ticket.id}:proposal`, title: 'Parked', skipped: false },
        { key: 'chief:chief:question', title: 'Chief of Staff', skipped: false },
      ]),
    );
    expect(fixture().read(read_review_cards)).toBeNull();
  } finally {
    await f.app.close();
    f.navigation.close();
  }
});

// Distinct risk: every screen shows the group the view sends with a Ticket, so that group must
// follow the Ticket's conversation in the same read. Only the real projection and route join the
// Ticket record with its conversation's attention. Reuses this fixture: no browser or second host.
test('a Ticket goes out with the group its conversation decides in the same read', async () => {
  const question = {
    request_id: 'request-1',
    questions: [
      {
        question_id: 'colour',
        header: 'Colour',
        question: 'Which colour?',
        options: [{ label: 'Blue', description: 'Calm' }],
        multi_select: false,
        allow_other: false,
      },
    ],
  };
  const sent = async (asking: boolean) => {
    const f = await setup(asking, [], [[1, 'user_input_requested', question]]);
    try {
      const request = encodeURIComponent(
        JSON.stringify({
          projection_version: 7,
          scope_generation: 1,
          locale: 'en-US',
          selected: { kind: 'ticket', id: f.ticketId },
          selected_conversation_id: null,
          review_conversation_ids: [],
          review_skipped_keys: [],
          review_priority_keys: [],
          windows: [],
        }),
      );
      const response = await f.app.inject(`/api/navigation/view/snapshot?view=${request}`);
      expect(response.statusCode).toBe(200);
      const record = (response.json() as CurrentViewSnapshot).content.records.find(
        (row) => row.kind === 'ticket' && row.id === f.ticketId,
      );
      return record?.value as Record<string, unknown> | undefined;
    } finally {
      await f.app.close();
      f.navigation.close();
    }
  };
  expect(await sent(true)).toMatchObject({ group: 'awaiting_answer', needs: 'owner_answer' });
  // The same Ticket ready for its next step, with no ask: it is its Worker's, never Empty.
  expect(await sent(false)).toMatchObject({ group: 'agent', needs: 'working' });
});

// Distinct risk: the activity marks each card from the stored queue, so only the real projection
// proves that its parts (proposal place, message sequence, ask time) match what Review stores
// when the owner skips, per card: a partly skipped entry is part new, and a newer part is new.
test('the Live Activity counts each Review card new or skipped by the shared skips', async () => {
  const f = await setup(true, [
    [1, 'message_to_owner', { text: 'Done' }],
    [2, 'permission_asked', { ask_id: 'ask', title: 'Run', detail: 'ls', options: [] }],
  ]);
  try {
    const ticket = propose(
      f.database,
      create(f.database, {
        title: 'Parked',
        settle_kickoff: false,
        stated_ceiling: 'needs_what_changes',
      }),
      'Success proposal',
    );
    const state = () =>
      Object.fromEntries(
        f.database.read(read_review_cards)!.map((card) => [card.key, card.skipped]),
      );
    const skip = (entries: ReviewSkipEntry[]) =>
      f.database.write((tx) => write_review_skips(tx, entries));
    const proposal = (order: [number, number]): ReviewSkipEntry => ({
      kind: 'ticket',
      id: ticket.id,
      marks: { proposal: { identity: 'from a phone', order }, messages: {}, asks: {} },
      at: 1,
      whole: true,
    });
    const chief = (marks: Partial<ReviewSkipEntry['marks']>, at: number): ReviewSkipEntry => ({
      kind: 'conversation',
      id: 'actual',
      marks: { proposal: null, messages: {}, asks: {}, ...marks },
      at,
      whole: false,
    });
    const placed: [number, number] = [
      ticket.pending_proposal!.created_at,
      ticket.pending_proposal_revision,
    ];
    const proposalKey = `ticket:${ticket.id}:proposal`;
    // No skips: every card is new.
    expect(state()).toEqual({
      [proposalKey]: false,
      'chief:chief:message:': false,
      'chief:chief:question': false,
    });
    // One device skips the Chief's message only: that entry is part new, part skipped.
    skip([chief({ messages: { actual: 1 } }, 2)]);
    expect(state()).toMatchObject({ 'chief:chief:message:': true, 'chief:chief:question': false });
    // Another device skips the ask and an older proposal. The skips converge, and the proposal
    // that arrived since is new.
    skip([chief({ asks: { actual: Number.MAX_SAFE_INTEGER } }, 3), proposal([placed[0] - 1, 0])]);
    expect(state()).toEqual({
      [proposalKey]: false,
      'chief:chief:message:': true,
      'chief:chief:question': true,
    });
    // The proposal skipped where it stands: everything is skipped.
    skip([proposal(placed)]);
    expect(Object.values(state())).toEqual([true, true, true]);
    // A newer message to the owner makes its card new again; the others stay skipped.
    f.database.write((tx) =>
      tx.run(
        "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) VALUES('actual',9,'message_to_owner','{}',0)",
      ),
    );
    expect(state()).toEqual({
      [proposalKey]: true,
      'chief:chief:message:': false,
      'chief:chief:question': true,
    });
  } finally {
    await f.app.close();
    f.navigation.close();
  }
});
