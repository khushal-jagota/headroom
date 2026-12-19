import { run } from '../cli/main.ts';
import { ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { installMiddleware } from '../core/http/middleware.ts';
import { WriteAdmission } from '../environments/write_admission.ts';
import { createDemoExposure } from '../demo/exposure.ts';
import Fastify from 'fastify';
import { expect, test } from 'vitest';
import { accept, advance, create, edit, fixture, manager, now, propose } from './ticket_fixture.ts';
import { apply } from '../tickets/core/apply.ts';
import { read_ticket } from '../tickets/data/index.ts';
import { set_manager_settled } from '../managers/data.ts';
import { OWNER } from '../core/contracts.ts';
import type { TransactionSql } from '../core/database/contracts.ts';
import { SignalPublicationCoordinator } from '../conversation/publication/coordinator.ts';
import { createSignalNavigationRuntime } from '../navigation/index.ts';
import { registerArea } from '../core/authority/register.ts';
import { loadConfig } from '../core/config.ts';
import { buildClock } from '../core/clock.ts';
import type { CurrentViewSnapshot } from '../../web/src/lib/navigation/contracts.ts';
import { read_review_queue, review_body } from '../navigation/views/review_cards.ts';
import type { ReviewQueueTicketEntry } from '../navigation/views/review_queue_contracts.ts';
import { read_review_cards } from '../notifications/live_activity.ts';
import type { ReviewSkipEntry } from '../review_skips/contracts.ts';
import { read_review_skips, write_review_skips } from '../review_skips/data.ts';

const view = encodeURIComponent(
  JSON.stringify({
    projection_version: 8,
    scope_generation: 1,
    locale: 'en-US',
    selected: { kind: 'chief', id: 'chief' },
    selected_conversation_id: null,
    windows: [],
  }),
);
const snapshotPath = `/api/navigation/view/snapshot?view=${view}`;

async function setup(
  asking = false,
  events: Array<[number, string, object, number?]> = [],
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
    for (const [sequence, kind, payload, at = 0] of events)
      tx.run(
        "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) VALUES('actual',?,?,?,?)",
        [sequence, kind, JSON.stringify(payload), at],
      );
    if (keyRequest)
      tx.run("INSERT INTO credential_requests VALUES(?,'actual','chief','chief','{}',?,10,10)", [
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
      start_conversation(tx, ticketId!, 'ticket-conversation');
      for (const [sequence, kind, payload] of ticketEvents)
        tx.run(
          "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) VALUES('ticket-conversation',?,?,?,0)",
          [sequence, kind, JSON.stringify(payload)],
        );
    });
  }
  producer = new SignalPublicationCoordinator({ database, require_runtime_ownership: () => {} });
  const running = new Set<string>();
  producer.bind_runtime((id) =>
    asking || running.has(id)
      ? {
          pending_permission_ask_ids: new Set(asking ? ['ask'] : []),
          pending_user_input_questions: new Map(),
        }
      : null,
  );
  producer.initialize();
  navigation = createSignalNavigationRuntime(producer);
  navigation.attach();
  attached = true;
  const app = Fastify({ forceCloseConnections: true });
  const config = loadConfig(undefined, { PLAN_TEST_MODE: '1' });
  const admission = new WriteAdmission(null);
  installMiddleware(app, config, admission);
  let revokeSnapshot = false;
  app.addHook('onSend', async (_request, _reply, payload) => {
    if (revokeSnapshot) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      producer!.invalidate('shutdown');
    }
    return payload;
  });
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
    running,
    admission,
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

// Reuse the snapshot's loopback server to exercise CLI transport, numbers and JSON.
async function checkAgentList(f: Awaited<ReturnType<typeof setup>>, base: string) {
  const parent = manager(f.database, 'Design');
  const other = manager(f.database, 'Research');
  const preview = 'Preview ' + 'large file '.repeat(15).trimEnd();
  f.running.add('research');
  const ticket = create(f.database, { title: 'Check icons' });
  const start = Math.floor(Date.now() / 1000) - 7200;
  f.running.add('actual');
  f.database.write((tx) => {
    tx.run(
      "INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,access,created_at,machine_id) VALUES('icons','codex','fixture','/synthetic','full',0,?)",
      [ORIGINAL_MAC_MACHINE_ID],
    );
    start_conversation(tx, ticket.id, 'icons');
    tx.run(
      "INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,access,created_at) VALUES('research','codex','fixture','/synthetic','full',0)",
    );
    tx.run("INSERT INTO agents(agent_key,conversation_id) VALUES(?,'research')", [
      'manager_' + other,
    ]);
    // Both the Manager and Chief refer to the same working conversation.
    tx.run("INSERT INTO agents(agent_key,conversation_id) VALUES(?,'actual')", [
      'manager_' + parent,
    ]);
    tx.run("INSERT INTO conversation_events VALUES('actual',1,'agent_message','{}',0)");
    tx.run("INSERT INTO conversation_events VALUES('icons',1,'background_task_started',?,?)", [
      JSON.stringify({ task_id: 'build', task_description: 'npm run build' }),
      start,
    ]);
    tx.run(
      "INSERT INTO conversation_background_tasks VALUES('icons','build','npm run build'),('icons','preview',?)",
      [preview],
    );
  });
  expect(advance(f.database, ticket).stage).toBe('done');
  // Lose one conversation record while its working pointer and owner remain.
  f.database.write((tx) =>
    tx.run("DELETE FROM navigation_records WHERE kind='conversation' AND id='research'"),
  );
  const cli = (...args: string[]) =>
    run(['agent', 'list', ...args], { PLAN_SERVER_URL: base, PLAN_ACTOR: 'chief' });
  const data = JSON.parse((await cli('--json')).stdout);
  const count = (await f.app.inject(snapshotPath)).json().content.counts.running_conversations;
  expect(count).toBe(3);
  expect(data.running_conversations).toBe(count);
  expect(data.agents).toHaveLength(count);
  expect(data.agents).toMatchObject([
    { kind: 'chief', activity: 'working', background_task_count: 0 },
    {
      kind: 'ticket',
      id: ticket.id,
      activity: 'background',
      machine_id: ticket.machine_id,
      background_task_count: 2,
      background_tasks: [
        { task_description: 'npm run build', started_at: start },
        { task_description: preview, started_at: null },
      ],
    },
    {
      kind: 'manager',
      id: other,
      title: 'Research',
      conversation_id: 'research',
      machine_name: 'Home',
      activity: null,
      reason: 'Missing activity',
    },
  ]);
  const human = (await cli()).stdout;
  expect(human).toContain('Agents working: 3');
  expect(human).toContain('chief · Chief of Staff · Home · working · background tasks: 0');
  expect(human).toContain(
    'manager · Research · Home · unknown · background tasks: 0 · Missing activity (research)',
  );
  expect(human).toContain('ticket · Check icons · Home · background · background tasks: 2');
  expect(human).toContain('npm run build · age 2h');
  expect(human).toContain(preview.slice(0, 119) + '… · age unknown');
}

// Distinct risk: inject bypasses Node's header parser. Reuse this fixture over loopback
// to prove a large body survives the real HTTP boundary and both read admission gates.
test('agent list agrees with navigation and large POST snapshots remain reads during update pauses', async () => {
  const f = await setup();
  const scope = {
    ...JSON.parse(decodeURIComponent(view)),
    windows: Array.from({ length: 60 }, (_, index) => ({
      section: 'rail_tickets',
      owner: { kind: 'manager', id: `${index}-${'m'.repeat(200)}` },
      group: 'all',
      child_filter: 'all',
      anchor: null,
      direction: 'after',
      limit: 0,
    })),
  };
  const body = JSON.stringify(scope);
  expect(Buffer.byteLength(body)).toBeGreaterThan(16 * 1024);
  expect(createDemoExposure().allows('POST', '/api/navigation/view/snapshot')).toBe(true);
  try {
    const base = await f.app.listen({ host: '127.0.0.1', port: 0 });
    await checkAgentList(f, base);
    const read = () =>
      fetch(`${base}/api/navigation/view/snapshot`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-panels-app-sha': 'stale' },
        body,
      });
    const response = await read();
    expect(response.status).toBe(200);
    expect((await response.json()).content.windows).toHaveLength(60);
    f.admission.close('update', 'sealed');
    const paused = await read();
    expect(paused.status).toBe(200);
    expect(paused.headers.get('cache-control')).toBe('no-store');
    expect(await paused.json()).toMatchObject({ event: 'snapshot', scope_generation: 1 });
    const invalid = await f.app.inject({
      method: 'POST',
      url: '/api/navigation/view/snapshot',
      payload: {},
    });
    expect(invalid.statusCode).toBe(400);
    f.revokeSnapshot();
    const revoked = await read();
    expect(revoked.status).toBe(503);
    expect(await revoked.json()).toEqual({ detail: 'navigation publication is not ready' });
  } finally {
    await f.app.close();
    f.navigation.close();
  }
});

// Distinct gap: nothing admitted an ask to the Review queue before. Only the real projection
// can show that it holds the Chief's card, keeps the unread list as it was, and drops the card
// when the ask is gone. Reuses this fixture: no Ticket, browser or second host.
test('a Chief with an open ask joins Review and not the unread list', async () => {
  const unreadMembers = async (f: Awaited<ReturnType<typeof setup>>) => {
    const request = encodeURIComponent(
      JSON.stringify({
        projection_version: 8,
        scope_generation: 1,
        locale: 'en-US',
        selected: { kind: 'chief', id: 'chief' },
        selected_conversation_id: null,
        windows: [
          {
            section: 'unread',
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
    return ((response.json() as CurrentViewSnapshot).content.windows[0]?.members ?? []).map(
      (key) => `${key.kind}:${key.id}`,
    );
  };
  const chiefEntry = (f: Awaited<ReturnType<typeof setup>>) => {
    const queue = f.database.read(read_review_queue);
    expect(queue.available).toBe(true);
    return queue.entries.find((entry) => entry.kind === 'conversation' && entry.id === 'actual');
  };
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
  const large = permission('x'.repeat(4096));
  const oversized = await setup(true, [[1, 'permission_asked', large]]);
  // An answered permission must not appear even if the conversation still awaits an answer.
  const superseded = await setup(true, [
    ...events('ls'),
    [4, 'permission_answered', { ask_id: 'ask', option_id: 'allow' }],
  ]);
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
  const keyed = await setup(
    false,
    [[1, 'permission_asked', permission('ls'), 20]],
    null,
    keyRequest,
  );
  const skipAsk = (f: typeof keyed) => {
    const { kind, id, ask } = chiefEntry(f)!;
    f.database.write((tx) =>
      write_review_skips(tx, [{ kind, id, marks: ask!.skip_mark, at: 21, whole: true }]),
    );
    expect(chiefEntry(f)?.ask?.skipped).toBe(true);
  };
  try {
    // The turn takes priority over an earlier key request. Its skip must not hide that key.
    expect(chiefEntry(keyed)?.ask).toMatchObject({
      waiting_since: 20,
      pending_ask: { kind: 'permission' },
    });
    skipAsk(keyed);
    keyed.database.write((tx) =>
      tx.run(
        "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) VALUES('actual',2,'turn_ended','{}',22)",
      ),
    );
    expect(chiefEntry(keyed)).toMatchObject({
      ask: { waiting_since: 10, pending_ask: { kind: 'credential_request', request: keyRequest } },
    });
    expect(keyed.database.read(read_review_queue).counts).toEqual({
      new_entries: 1,
      skipped_entries: 0,
      new_cards: 1,
      skipped_cards: 0,
    });
    // Distinct risk: an offline Review card has only the server queue. It must carry the read
    // bound (the newest owner message, not the newest event) and the waiting ask in the
    // conversation route's shape, only while it waits, and never an ask over the cap.
    expect(chiefEntry(answerable)).toMatchObject({
      message: { latest_sequence: 1 },
      ask: { pending_ask: { kind: 'permission', ...permission('ls') } },
    });
    expect(chiefEntry(answered)).toMatchObject({
      message: { latest_sequence: 1 },
      ask: null,
    });
    // Both asks exceed the cap and share a timestamp. Only the first was skipped.
    expect(chiefEntry(oversized)?.ask?.pending_ask).toBeNull();
    skipAsk(oversized);
    oversized.database.write((tx) =>
      tx.run(
        "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) VALUES('actual',2,'permission_asked',?,0)",
        [JSON.stringify({ ...large, ask_id: 'another' })],
      ),
    );
    expect(chiefEntry(oversized)?.ask).toMatchObject({ pending_ask: null, skipped: false });
    expect(chiefEntry(superseded)).toMatchObject({ ask: { pending_ask: null } });
    // Navigation snapshots never spend their record budget on pending_ask.
    const outside = (await answerable.app.inject(snapshotPath)).json() as CurrentViewSnapshot;
    const plain = outside.content.records.find(
      (record) => record.kind === 'conversation' && record.id === 'actual',
    )?.value;
    expect(plain).toMatchObject({ latest_owner_message_sequence: 1 });
    expect(plain).not.toHaveProperty('pending_ask');
    expect(plain).not.toHaveProperty('pending_ask_identity');
    expect(asking.database.read(read_review_queue)).toMatchObject({
      available: true,
      counts: { new_entries: 1, skipped_entries: 0, new_cards: 1, skipped_cards: 0 },
    });
    expect(await unreadMembers(asking)).toEqual([]);
    expect(quiet.database.read(read_review_queue)).toMatchObject({
      available: true,
      counts: { new_entries: 0, skipped_entries: 0, new_cards: 0, skipped_cards: 0 },
      entries: [],
    });
    // Distinct risk: GET /api/review rebuilt on this queue must show the same ask-only card,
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
    expect(fixture().read(read_review_queue)).toEqual({
      available: false,
      installation_id: null,
      counts: null,
      entries: [],
    });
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

// Distinct gap: a Ticket waiting on an ask must carry its pending_ask directly on the server
// Review queue entry so both Web and iPhone can answer it without navigation-record coupling.
test('a Ticket waiting on an ask carries its pending_ask on the server Review queue', async () => {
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
  try {
    const queue = f.database.read(read_review_queue);
    expect(queue.available).toBe(true);
    const entry = queue.entries.find((item) => item.kind === 'ticket' && item.id === f.ticketId);
    expect(entry).toMatchObject({
      kind: 'ticket',
      id: f.ticketId,
      ask: { pending_ask: { kind: 'user_input', ...ask } },
    });
  } finally {
    await f.app.close();
    f.navigation.close();
  }
});

// Distinct risk: the Review queue is a stored projection, so only the real projection can show
// that a parked proposal on a Ticket behind an unfinished blocker is left out of the queue and its
// count, and that finishing the blocker brings it in again. Reuses this fixture: no browser or
// second host. The Ticket read, the notification flag and the Review member share one blocker rule.
test('a blocker holds proposals, messages and assignments until it is done', async () => {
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
    // The Chief's proposal alone cannot expose a stage that leaks into Paired.
    // Use the same blocker and snapshot to check the Manager's group and sidebar totals.
    const parent = { kind: 'manager', id: manager(f.database, 'Example') };
    const reaction = create(f.database, {
      manager_id: parent.id,
      blocked_by_ticket_ids: [blocker.id],
      workflow: {
        ...blocker.workflow,
        specialist_skill: null,
        stages: blocker.workflow.stages.map((stage) =>
          stage.id === 'needs_what_changes'
            ? { ...stage, id: 'needs_reaction', label: 'Reaction', ownership_mode: 'user' as const }
            : stage,
        ),
      },
    });
    f.database.write((tx) => {
      tx.run(
        "INSERT INTO conversations (conversation_id,backend_key,model,workspace_folder,access,created_at) VALUES('react','codex','fixture','/synthetic','full',0)",
      );
      tx.run(
        "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) VALUES('react',1,'message_to_owner',?,10)",
        [JSON.stringify({ text: 'Progress' })],
      );
      start_conversation(tx, reaction.id, 'react');
    });
    const chief = { kind: 'chief', id: 'chief' };
    const window = (owner: typeof parent, section: string, group: string) => ({
      section,
      owner,
      group,
      child_filter: section === 'children' ? 'active' : 'all',
      anchor: null,
      direction: 'after',
      limit: 9,
    });
    const windows = [
      window(chief, 'rail_tickets', 'all'),
      window(chief, 'children', 'all'),
      window(parent, 'children', 'assigned'),
      window(parent, 'children', 'blocked'),
      window(parent, 'rail_tickets', 'assigned'),
      window(parent, 'rail_tickets', 'all'),
    ];
    const memberships = async () => {
      const request = encodeURIComponent(
        JSON.stringify({
          projection_version: 8,
          scope_generation: 1,
          locale: 'en-US',
          selected: null,
          selected_conversation_id: null,
          windows,
        }),
      );
      const response = await f.app.inject(`/api/navigation/view/snapshot?view=${request}`);
      expect(response.statusCode).toBe(200);
      return (response.json() as CurrentViewSnapshot).content.windows;
    };
    const reactionRow = { total: 1, members: [{ kind: 'ticket', id: reaction.id }] };
    const empty = { total: 0, members: [] };
    const before = await memberships();
    expect(before.slice(2)).toMatchObject([empty, reactionRow, empty, empty]);
    expect(before[0].total).toBe(1);
    expect(before[0].members).not.toContainEqual({ kind: 'ticket', id: blocked.id });
    expect(before[1].members).toContainEqual({ kind: 'ticket', id: blocked.id });
    expect(f.database.read(review_body)).toEqual({ available: true, total: 0, cards: [] });
    const flag = (id: string, type: string) =>
      f.database.read(
        (sql) =>
          sql.get<{ active: number }>(
            'SELECT active FROM notification_attention_state WHERE subject_id=? AND notification_type=?',
            [id, type],
          )?.active,
      );
    expect(flag(blocked.id, 'awaiting_approval')).toBe(0);
    expect(flag(reaction.id, 'assigned')).toBe(0);
    expect(flag(reaction.id, 'awaiting_reply')).toBe(1);
    advance(f.database, blocker);
    const after = await memberships();
    expect(after.slice(2)).toMatchObject([reactionRow, empty, reactionRow, reactionRow]);
    expect(after[0].total).toBe(1);
    expect(after[0].members).toContainEqual({ kind: 'ticket', id: blocked.id });
    expect(after[1].members).toContainEqual({ kind: 'ticket', id: blocked.id });
    expect(f.database.read(review_body)).toMatchObject({
      available: true,
      total: 2,
      cards: expect.arrayContaining([
        expect.objectContaining({ id: blocked.id, waits: ['proposal'] }),
        expect.objectContaining({ id: reaction.id, waits: ['message'] }),
      ]),
    });
    expect(flag(blocked.id, 'awaiting_approval')).toBe(1);
    expect(flag(reaction.id, 'assigned')).toBe(1);

    // Writing skips elsewhere must not discard a skipped message during a temporary block.
    const queue = f.database.read(read_review_queue);
    if (!queue.available) throw new Error('Review unavailable');
    const card = queue.entries.find((entry) => entry.id === reaction.id)!;
    f.database.write((tx) =>
      write_review_skips(tx, [
        { kind: 'ticket', id: reaction.id, marks: card.skip_mark, whole: true, at: 1 },
      ]),
    );
    f.database.write((tx) => apply(tx, 'block', blocked.id, reaction.id, now));
    f.database.write((tx) => write_review_skips(tx, []));
    f.database.write((tx) => apply(tx, 'unblock', blocked.id, reaction.id, now));
    const restored = f.database.read(read_review_queue);
    expect(
      restored.available && restored.entries.find((entry) => entry.id === reaction.id)?.skipped,
    ).toBe(true);

    // A block preserves a skip only while the message still belongs to the current conversation.
    f.database.write((tx) => apply(tx, 'block', blocked.id, reaction.id, now));
    f.database.write((tx) =>
      apply(tx, 'conversation_link_cleared', reaction.id, {
        expected_conversation_id: 'react',
        now,
      }),
    );
    f.database.write((tx) => write_review_skips(tx, []));
    expect(f.database.read(read_review_skips)).toEqual([]);

    // A one-row Done window must select the last completion before it cuts the page.
    const later = advance(
      f.database,
      create(f.database, { title: 'Zulu', now: now + 1 }),
      'needs_consequences',
    );
    const pending = propose(f.database, later, 'Finished', now + 2);
    accept(f.database, pending, 'consequences', null, OWNER, now + 3);
    edit(f.database, blocker, { recap: 'Later edit' }, OWNER, now + 4);
    windows.splice(0, windows.length, {
      ...window(chief, 'children', 'all'),
      child_filter: 'done',
      limit: 1,
    });
    expect(await memberships()).toMatchObject([{ total: 2, members: [{ id: later.id }] }]);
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
          projection_version: 8,
          scope_generation: 1,
          locale: 'en-US',
          selected: { kind: 'ticket', id: f.ticketId },
          selected_conversation_id: null,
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
// proves that its parts (proposal place, message sequence, ask identity) match what Review stores
// when the owner skips, per card: a partly skipped entry is part new, and a newer part is new.
test('the Live Activity counts each Review card new or skipped by the shared skips', async () => {
  const f = await setup(true, [
    [1, 'message_to_owner', { text: 'Done' }, 10],
    [2, 'permission_asked', { ask_id: 'ask', title: 'Run', detail: 'ls', options: [] }, 30],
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
      20,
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
    const placed: [number, number] = [ticket.pending_proposal!.created_at, ticket.proposal_id];
    const proposalKey = `ticket:${ticket.id}:proposal`;
    // No skips: every card is new.
    expect(state()).toEqual({
      [proposalKey]: false,
      'chief:chief:message:': false,
      'chief:chief:question': false,
    });
    // One device skips the Chief's message only: that entry is part new, part skipped.
    skip([chief({ messages: { actual: 1 } }, 2)]);
    // A skip leaves the badge and CLI total intact. The proposal separates the two Chief cards.
    const snapshot = (await f.app.inject(snapshotPath)).json() as CurrentViewSnapshot;
    expect(snapshot.content.counts.review).toBe(3);
    expect(f.database.read(review_body)).toMatchObject({
      total: 3,
      cards: [
        { kind: 'chief', waits: ['message'], waiting_since: 10 },
        { kind: 'ticket', waits: ['proposal'], waiting_since: 20 },
        { kind: 'chief', waits: ['question'], waiting_since: 30 },
      ],
    });
    expect(state()).toMatchObject({ 'chief:chief:message:': true, 'chief:chief:question': false });
    // Another device skips the ask and an older proposal. The skips converge, and the proposal
    // that arrived since is new.
    const ask = f.database
      .read(read_review_queue)
      .entries.find((entry) => entry.id === 'actual')!.ask!;
    skip([chief(ask.skip_mark, 3), proposal([placed[0] - 1, 0])]);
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

// Distinct risk: settling a Manager previously left its child Tickets' unread messages and asks in
// Review (the production stale-item bug). This proves the real projection, Review queue, CLI body,
// navigation count, and Live Activity all agree through settle, reopen, and reparenting.
test('settling a Manager drops child Ticket messages and asks from Review while keeping parked proposals', async () => {
  const f = await setup(true);
  try {
    const createConversation = (id: string, text: string) =>
      f.database.write((tx) => {
        tx.run(
          `INSERT INTO conversations
            (conversation_id,backend_key,model,workspace_folder,access,created_at)
            VALUES(?,'codex','fixture','/synthetic','full',0)`,
          [id],
        );
        tx.run(
          "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) VALUES(?,1,'message_to_owner',?,10)",
          [id, JSON.stringify({ text })],
        );
        tx.run(
          "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) VALUES(?,2,'permission_asked',?,11)",
          [id, JSON.stringify({ ask_id: 'ask', title: 'Run', detail: 'ls', options: [] })],
        );
      });
    f.database.write((tx) => {
      tx.run(
        "INSERT INTO managers(id,project_id,title,manager_backend,manager_model,settled,sidebar_position,created_at,updated_at) VALUES('m-settled','project_vylo','Settling Manager','codex','gpt-6.1-sol',0,0,1,1)",
      );
      tx.run(
        "INSERT INTO managers(id,project_id,title,manager_backend,manager_model,settled,sidebar_position,created_at,updated_at) VALUES('m-live','project_vylo','Live Manager','codex','gpt-6.1-sol',0,1,1,1)",
      );
    });
    const childMsg = create(f.database, {
      title: 'Child With Message And Ask',
      settle_kickoff: true,
      manager_kind: 'manager',
      manager_id: 'm-settled',
    });
    const childProp = propose(
      f.database,
      create(f.database, {
        title: 'Child With Proposal And Message',
        settle_kickoff: false,
        stated_ceiling: 'needs_what_changes',
        manager_kind: 'manager',
        manager_id: 'm-settled',
      }),
      'Parked brief proposal',
    );
    createConversation('conv-child-msg', 'Child message 1');
    createConversation('conv-child-prop', 'Child message 2');
    f.database.write((tx) => {
      start_conversation(tx, childMsg.id, 'conv-child-msg');
      start_conversation(tx, childProp.id, 'conv-child-prop');
    });

    const ticketEntries = (): ReviewQueueTicketEntry[] => {
      const queue = f.database.read(read_review_queue);
      if (!queue.available) return [];
      return queue.entries.filter(
        (entry): entry is ReviewQueueTicketEntry => entry.kind === 'ticket',
      );
    };
    const liveCardKeys = () => f.database.read(read_review_cards)!.map((card) => card.key);
    const reviewCount = async () =>
      ((await f.app.inject(snapshotPath)).json() as CurrentViewSnapshot).content.counts.review;

    // Before settle: both child Tickets appear with their unread messages and asks; childProp also has its proposal.
    expect(
      ticketEntries()
        .map((entry) => entry.id)
        .sort(),
    ).toEqual([childMsg.id, childProp.id].sort());
    expect(ticketEntries().find((e) => e.id === childMsg.id)).toMatchObject({
      proposal: null,
      messages: [{ conversation_id: 'conv-child-msg' }],
      ask: { conversation_id: 'conv-child-msg' },
    });
    expect(ticketEntries().find((e) => e.id === childProp.id)).toMatchObject({
      proposal: { ticket_id: childProp.id },
      messages: [{ conversation_id: 'conv-child-prop' }],
      ask: { conversation_id: 'conv-child-prop' },
    });
    expect(await reviewCount()).toBe(3); // Chief ask + 2 child Tickets

    // A block hides the message even if a permission keeps the same Ticket in Review.
    f.database.write((tx) => apply(tx, 'block', childProp.id, childMsg.id, now));
    expect(ticketEntries().find((e) => e.id === childMsg.id)).toMatchObject({
      messages: [],
      ask: { conversation_id: 'conv-child-msg' },
    });
    expect(liveCardKeys()).toContain(`ticket:${childMsg.id}:question`);
    expect(liveCardKeys()).not.toContain(`ticket:${childMsg.id}:message:conv-child-msg`);
    const answerAlert = () =>
      f.database.read(
        (sql) =>
          sql.get<{ active: number }>(
            "SELECT active FROM notification_attention_state WHERE subject_id=? AND notification_type='awaiting_answer'",
            [childMsg.id],
          )?.active,
      );
    expect(answerAlert()).toBe(1);
    f.database.write((tx) => apply(tx, 'unblock', childProp.id, childMsg.id, now));
    // Settle the Manager: childMsg leaves Review completely; childProp keeps only its parked proposal.
    const settle = (settled: boolean) =>
      f.database.write((tx) =>
        set_manager_settled(tx, 'm-settled', {
          settled,
          principal: OWNER,
          clock: buildClock(loadConfig(undefined, { PLAN_TEST_MODE: '1' })),
        }),
      );
    settle(true);
    // The global working count still includes both hidden Tickets and the Chief.
    const active = (await f.app.inject('/api/navigation/view/working-agents')).json();
    const counts = (await f.app.inject(snapshotPath)).json().content.counts;
    expect(active.running_conversations).toBe(counts.running_conversations);
    expect(active.agents).toHaveLength(active.running_conversations);
    expect(active.agents).toMatchObject([
      {
        kind: 'chief',
        id: 'chief',
        title: 'Chief of Staff',
        conversation_id: 'actual',
        activity: 'waiting_for_you',
      },
      {
        kind: 'ticket',
        id: childMsg.id,
        title: childMsg.title,
        conversation_id: 'conv-child-msg',
        activity: 'waiting_for_you',
      },
      {
        kind: 'ticket',
        id: childProp.id,
        title: childProp.title,
        conversation_id: 'conv-child-prop',
        activity: 'waiting_for_you',
      },
    ]);
    expect(answerAlert()).toBe(0);
    expect(ticketEntries().map((entry) => entry.id)).toEqual([childProp.id]);
    // Review needs the assignment even after settlement, so it can resolve the avatar and gutter.
    expect(ticketEntries()[0]).toMatchObject({
      id: childProp.id,
      manager_id: 'm-settled',
      project_id: 'project_vylo',
      proposal: { ticket_id: childProp.id },
      messages: [],
      ask: null,
    });
    const queue = f.database.read(read_review_queue);
    expect(queue.entries.find((entry) => entry.kind === 'conversation')).toMatchObject({
      owner_kind: 'chief',
      project_id: null,
    });
    expect(await reviewCount()).toBe(2); // Chief ask + childProp proposal
    expect(f.database.read(review_body).cards.map((c) => c.id)).not.toContain(childMsg.id);
    expect(liveCardKeys()).not.toContain(`ticket:${childMsg.id}:message:conv-child-msg`);
    expect(liveCardKeys()).not.toContain(`ticket:${childMsg.id}:question`);
    expect(liveCardKeys()).toContain(`ticket:${childProp.id}:proposal`);
    expect(liveCardKeys()).not.toContain(`ticket:${childProp.id}:message:conv-child-prop`);

    // Moving childMsg to a live Manager restores its unread message and ask in Review.
    f.database.write((tx) => assign(tx, childMsg.id, 'm-live'));
    expect(ticketEntries().find((e) => e.id === childMsg.id)).toMatchObject({
      messages: [{ conversation_id: 'conv-child-msg' }],
      ask: { conversation_id: 'conv-child-msg' },
    });

    // Moving childMsg back into the settled Manager drops it again, and reopening the Manager restores both.
    f.database.write((tx) => assign(tx, childMsg.id, 'm-settled'));
    expect(ticketEntries().map((entry) => entry.id)).toEqual([childProp.id]);
    settle(false);
    expect(answerAlert()).toBe(1);
    expect(
      ticketEntries()
        .map((entry) => entry.id)
        .sort(),
    ).toEqual([childMsg.id, childProp.id].sort());
    expect(ticketEntries().find((e) => e.id === childProp.id)?.messages).toHaveLength(1);

    // A restart clears the link before a replacement exists. The proposal keeps its own place.
    f.database.write((tx) => {
      apply(tx, 'worker_restarted', childMsg.id, { killed_conversation_id: 'conv-child-msg', now });
      apply(tx, 'worker_restarted', childProp.id, {
        killed_conversation_id: 'conv-child-prop',
        now,
      });
    });
    expect(ticketEntries()).toMatchObject([
      {
        id: childProp.id,
        waiting_since: childProp.pending_proposal!.created_at,
        messages: [],
        ask: null,
      },
    ]);
    expect(await reviewCount()).toBe(2); // Chief ask + childProp proposal
  } finally {
    await f.app.close();
    f.navigation.close();
  }
});

// Distinct risk: clients previously loaded only a 60-card Review window and guessed counts for
// skipped entries beyond 60. This proves the server evaluates skips across all entries with no cap.
test('server-evaluated skips stay exact beyond 60 Review entries when an item past 60 changes', async () => {
  const f = await setup(false);
  try {
    const ids: string[] = [];
    for (let index = 0; index < 65; index += 1) {
      const ticket = propose(
        f.database,
        create(f.database, {
          title: `Ticket ${index}`,
          settle_kickoff: false,
          stated_ceiling: 'needs_what_changes',
        }),
        `Brief ${index}`,
      );
      ids.push(ticket.id);
    }
    const before = f.database.read(read_review_queue);
    expect(before.available).toBe(true);
    expect(before.counts).toEqual({
      new_entries: 65,
      skipped_entries: 0,
      new_cards: 65,
      skipped_cards: 0,
    });
    // Skip all 65 using the server's stamped marks.
    const skips: ReviewSkipEntry[] = before.entries.map((entry) => ({
      kind: entry.kind,
      id: entry.id,
      marks: entry.skip_mark,
      at: 100,
      whole: true,
    }));
    f.database.write((tx) => write_review_skips(tx, skips));
    const allSkipped = f.database.read(read_review_queue);
    expect(allSkipped.counts).toEqual({
      new_entries: 0,
      skipped_entries: 65,
      new_cards: 0,
      skipped_cards: 65,
    });
    // Replace the proposal on the 65th item (past the old 60-card window cap).
    const lastId = ids[64];
    propose(
      f.database,
      f.database.read((sql) => read_ticket(sql, lastId)),
      'Brief 64 again',
    );
    const after = f.database.read(read_review_queue);
    expect(after.counts).toEqual({
      new_entries: 1,
      skipped_entries: 64,
      new_cards: 1,
      skipped_cards: 64,
    });
    expect(after.entries.find((entry) => entry.id === lastId)?.skipped).toBe(false);
  } finally {
    await f.app.close();
    f.navigation.close();
  }
});

function start_conversation(tx: TransactionSql, ticket_id: string, conversation_id: string) {
  apply(tx, 'conversation_started', ticket_id, {
    conversation_id,
    backend: 'codex',
    model: 'fixture',
    reasoning_effort: null,
    now,
  });
}
function assign(tx: TransactionSql, ticket_id: string, manager_id: string) {
  apply(tx, 'edit', ticket_id, {
    edit: { manager: { kind: 'manager', id: manager_id } },
    title_max_chars: 200,
    principal: OWNER,
    now,
  });
}
