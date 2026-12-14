import { setup as core_setup } from './conversation_core_fixture.ts';
import { send_message } from '../message_delivery/service.ts';
import { settle_recipient_event } from '../message_delivery/data/recipient_deliveries.ts';
import { VendorSessionCursorRebound } from '../conversation/backends/contracts.ts';
import { RETENTION_SECONDS } from '../ticket_workspaces/contracts.ts';
import { read_workspace_states } from '../ticket_workspaces/data.ts';
import { PromptDiscardedEventPayload } from '../conversation/events.ts';
/** Gaps: autonomous orchestration and delivery fates are absent from Ticket route proofs.
 * Reuses Ticket SQLite fixtures and the existing in-memory contract. No provider adapter.
 */
import { afterEach, expect, test, vi } from 'vitest';
import {
  fixture,
  manager,
  fixture_path,
  requeue_step,
  fail_step,
  create as create_ticket,
  edit,
  read,
  now,
  start_step,
  propose,
  advance,
} from './ticket_fixture.ts';
import * as data from '../tickets/data/index.ts';
import * as step_attempts from '../tickets/data/step_attempts.ts';
import { apply as apply_decision } from '../tickets/core/decide.ts';
import { ConversationMessageFiles } from '../conversation/record/message_files.ts';
import { apply } from '../tickets/core/apply.ts';
import { restart_worker } from '../tickets/worker_restart.ts';
import { OWNER, PlannerError } from '../core/contracts.ts';
import { configured_worker_type_registry } from '../worker_types/configuration.ts';
import { InMemoryConversationSystem } from '../conversation/in_memory_conversation_system.ts';
import {
  PromptDeliveryRefused,
  PromptDeliverySuppressed,
  PromptDeliveryUncertain,
  PromptDeliveryStarted,
} from '../conversation/contracts.ts';
import { start_ready_worker_step } from '../runtime/worker_step_start.ts';
import { message_content_text } from '../conversation/message_content.ts';
import { manager_agent_key } from '../managers/data.ts';
import { notice_recipients, write_delivery_failure_notice } from '../needs/data.ts';
import { Mover, type MoverOptions } from '../needs/mover.ts';
import { prepare_background_loops } from '../core/loops.ts';
import { dirname } from 'node:path';
import { configure_conversation_start } from '../runtime/conversation_start.ts';
import { TestClock } from '../core/clock.ts';
import { ShutdownDeadlineExceeded } from '../lifecycle/contracts.ts';
import { Deferred } from '../core/deferred.ts';
import { acquireLock } from '../core/locks/index.ts';
import { ChangeSignal } from '../core/changes/index.ts';
import { AutomaticStartAdmission, explicit_start } from '../conversation/start_admission/index.ts';
import { HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import * as readiness from '../runtime/worker_step_readiness.ts';
afterEach(() => vi.restoreAllMocks());
// Ordinary-step cases start after the initial approval instruction reached its Worker.
function create(...args: Parameters<typeof create_ticket>): ReturnType<typeof create_ticket> {
  const ticket = create_ticket(...args);
  args[0].write((sql) =>
    sql.run("UPDATE ticket_step_attempts SET decision_notes='[]' WHERE ticket_id=?", [ticket.id]),
  );
  return ticket;
}
/** The mover that starts this fixture's steps. */
function mover(
  db: ReturnType<typeof fixture>,
  system: InMemoryConversationSystem,
  steps: MoverOptions['steps'],
  extra: Partial<MoverOptions> & { automatic_tickets_created_after?: number } = {},
): Mover {
  return new Mover({
    database: db,
    clock: new TestClock('2026-07-04T10:00:00+00:00'),
    conversation_system: system,
    assert_database_owned() {},
    workspace_context: {
      db_path: fixture_path(db),
      workspace_root: dirname(fixture_path(db)),
      automatic_tickets_created_after: extra.automatic_tickets_created_after,
    },
    steps,
    ...extra,
  });
}
function setup() {
  const db = fixture();
  configure_conversation_start(db, {
    db_path: fixture_path(db),
    workspace_root: dirname(fixture_path(db)),
  });
  const system = new InMemoryConversationSystem();
  const send = system.send.bind(system);
  vi.spyOn(system, 'send').mockImplementation(async (id, content, options) => {
    if (options.recording_receipt?.in_admission) {
      db.write((tx) => options.recording_receipt!.in_admission!(tx, id));
      options.recording_receipt.admitted?.();
    }
    return send(id, content, options);
  });
  const options = {
    connect_database: () => db,
    conversation_system: system,
    worker_type_registry: configured_worker_type_registry(),
    now: () => now,
  };
  return { db, system, options };
}

test('offline Managers leave the next pass free for a Manager on another machine', async () => {
  const { db, system } = setup();
  const clock = new TestClock(new Date(now * 1000).toISOString());
  const starts = new AutomaticStartAdmission({ clock: () => clock.nowUnix() });
  Object.assign(system, { start_admission: starts });
  const loop = mover(db, system, undefined, { clock });
  for (let i = 0; i <= starts.limit; i++) {
    const id = manager(db, `Manager ${i}`);
    db.write((tx) => {
      tx.run('INSERT INTO agents(agent_key,machine_id) VALUES (?,?)', [
        manager_agent_key(id),
        i < starts.limit ? ORIGINAL_MAC_MACHINE_ID : HOME_MACHINE_ID,
      ]);
      write_delivery_failure_notice(tx, {
        submission_id: id,
        sender: { kind: 'manager', id },
        summary: i < starts.limit ? 'Offline' : 'Online',
        now: now - starts.limit + i,
      });
    });
  }
  for (let pass = 0; pass < 2; pass++) {
    await loop.poll_once();
    await loop.drain();
  }
  expect(
    vi.mocked(system.send).mock.calls.map(([, content]) => message_content_text(content)),
  ).toEqual([expect.stringContaining('Online')]);
  expect(db.read((sql) => notice_recipients(sql, { now: now + 5 }))).toHaveLength(starts.limit);
});

// Python restart ports: the existing sequential HTTP list cannot interleave a
// Worker proposal or replacement claim with an awaited kill, or race the link lock.
test('the trial automatically starts only new Tickets without changing copied Tickets', async () => {
  const { db, system, options } = setup();
  const copied = create_ticket(db, { now: now - 1 });
  const fresh = create_ticket(db, { now });
  const before = read(db, copied.id);
  const automatic = { ...options, automatic_tickets_created_after: now };
  const loop = mover(db, system, options, { automatic_tickets_created_after: now });
  expect(await loop.poll_once()).toEqual([fresh.id]);
  await loop.drain();
  expect(read(db, copied.id)).toEqual(before);
  expect(read(db, fresh.id).conversation_id).not.toBeNull();
  expect((await start_ready_worker_step(copied.id, automatic)).started).toBe(false);
  expect((await start_ready_worker_step(copied.id, options)).started).toBe(true);
});

test('restart keeps a worker completion that lands during kill', async () => {
  const { db, system, options } = setup();
  const ticket = create(db);
  await start_ready_worker_step(ticket.id, options);
  const old_id = read(db, ticket.id).conversation_id!;
  const kill = system.kill.bind(system);
  vi.spyOn(system, 'kill').mockImplementation(async (id) => {
    propose(db, read(db, ticket.id), 'Completed while restart waited.');
    await kill(id);
  });
  const result = await restart_worker(system, db, OWNER, ticket.id, { now: options.now });
  expect(result.step_queued).toBe(false);
  expect(read(db, ticket.id)).toMatchObject({
    step_attempt: null,
    conversation_id: null,
    pending_proposal: { body: 'Completed while restart waited.' },
  });
  expect(system.backend_prompt_writes(old_id)).toHaveLength(1);
});

test('restart releases the current errored claim generation after kill', async () => {
  const { db, system, options } = setup();
  const ticket = create(db);
  await start_ready_worker_step(ticket.id, options);
  const claimed = read(db, ticket.id);
  fail_step(db, ticket.id, 'delivery uncertain');
  const admitted = read(db, ticket.id);
  const kill = system.kill.bind(system);
  vi.spyOn(system, 'kill').mockImplementation(async (id) => {
    expect(requeue_step(db, ticket.id, admitted)).toBe(true);
    fail_step(db, ticket.id, 'delivery uncertain');
    await kill(id);
  });
  const result = await restart_worker(system, db, OWNER, ticket.id, { now: options.now });
  expect(result).toMatchObject({ step_queued: true, step_waits_for: null });
  // The mover starts the fresh step.
  expect((await start_ready_worker_step(ticket.id, options)).started).toBe(true);
  const restarted = read(db, ticket.id);
  expect(restarted.step_attempt?.state).toBe('active');
  expect(restarted.step_attempt!.attempt_id).toBeGreaterThan(admitted.step_attempt!.attempt_id);
  expect(restarted.conversation_id).not.toBe(claimed.conversation_id);
});

// Gap: successful restart races do not prove that failed cleanup reopens message admission.
// Reuse the in-memory contract and SQLite fixture to retain the source until cleanup permits retry.
test('failed restart admits messages to its retained source and requires cleanup before retry', async () => {
  const { db, system, options } = setup();
  const ticket = create(db);
  await start_ready_worker_step(ticket.id, options);
  const old_id = read(db, ticket.id).conversation_id!;
  let cleanup_complete = false;
  const kill = system.kill.bind(system);
  vi.spyOn(system, 'kill_for_restart').mockImplementation(async (id, _ticket_id, finish) => {
    await kill(id);
    await finish(() => {
      if (!cleanup_complete) throw new PlannerError('retry_later', 'Worker cleanup is not proven');
    });
  });
  const restart = () => restart_worker(system, db, OWNER, ticket.id, { now: options.now });
  const lifecycle = () =>
    db.read((sql) =>
      sql.get<{ retiring: number }>(
        "SELECT retiring FROM recipient_lifecycles WHERE recipient_kind='ticket' AND recipient_id=?",
        [ticket.id],
      ),
    );

  await expect(restart()).rejects.toMatchObject({ code: 'retry_later' });
  expect(lifecycle()).toEqual({ retiring: 0 });
  expect(read(db, ticket.id)).toMatchObject({
    conversation_id: old_id,
    step_attempt: expect.objectContaining({ state: 'errored' }),
  });
  const message = await send_message(
    system,
    db,
    new TestClock(new Date(now * 1000).toISOString()),
    { principal: OWNER, conversationId: null },
    { kind: 'ticket', id: ticket.id },
    'Correction after cleanup failed',
    'queue',
  );
  expect(message.conversation_id).toBe(old_id);
  expect(message.fate).toBeInstanceOf(PromptDeliveryStarted);
  expect(read(db, ticket.id).conversation_id).toBe(old_id);

  await expect(restart()).rejects.toMatchObject({ code: 'retry_later' });
  expect(lifecycle()).toEqual({ retiring: 0 });
  expect(read(db, ticket.id).step_attempt?.state).toBe('errored');

  cleanup_complete = true;
  await expect(restart()).resolves.toMatchObject({ step_queued: true });
  expect((await start_ready_worker_step(ticket.id, options)).started).toBe(true);
  expect(read(db, ticket.id).conversation_id).not.toBe(old_id);
  expect(lifecycle()).toEqual({ retiring: 0 });
});

test('restart defers the next opener, and the fresh step starts once in a fresh conversation', async () => {
  const { db, system, options } = setup();
  const ticket = edit(db, create(db), { ceiling: 'needs_implementation' });
  await start_ready_worker_step(ticket.id, options);
  const old_id = read(db, ticket.id).conversation_id!;
  let announce_kill!: () => void;
  const kill_started = new Promise<void>((resolve) => (announce_kill = resolve));
  let release_kill!: () => void;
  const may_kill = new Promise<void>((resolve) => (release_kill = resolve));
  const kill = system.kill.bind(system);
  vi.spyOn(system, 'kill').mockImplementation(async (id) => {
    announce_kill();
    await may_kill;
    await kill(id);
  });
  const restarting = restart_worker(system, db, OWNER, ticket.id, { now: options.now });
  await kill_started;
  try {
    propose(db, read(db, ticket.id), 'Advance before the next opener.');
    let next_settled = false;
    const next_step = start_ready_worker_step(ticket.id, options).then((result) => {
      next_settled = true;
      return result;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(next_settled).toBe(true);
    await expect(
      send_message(
        system,
        db,
        new TestClock(new Date(now * 1000).toISOString()),
        { principal: OWNER, conversationId: null },
        { kind: 'ticket', id: ticket.id },
        'stale correction',
        'steer',
      ),
    ).rejects.toMatchObject({ code: 'validation' });
    expect(system.backend_prompt_writes(old_id)).toHaveLength(1);
    release_kill();
    const [restarted, next] = await Promise.all([restarting, next_step]);
    expect(next.started).toBe(false);
    expect(restarted.step_queued).toBe(true);
    expect((await start_ready_worker_step(ticket.id, options)).started).toBe(true);
    expect((await start_ready_worker_step(ticket.id, options)).started).toBe(false);
    const current = read(db, ticket.id);
    expect(current.stage).toBe('needs_implementation');
    expect(current.step_attempt?.state).toBe('active');
    expect(current.conversation_id).not.toBeNull();
    expect(current.conversation_id).not.toBe(old_id);
    expect(system.backend_prompt_writes(old_id)).toHaveLength(1);
  } finally {
    release_kill();
    await restarting;
  }
});

// The HTTP restart list never reaches an absent Mac. Admission must not kill,
// start, edit launch configuration, or change its already-owned claim/link.
test('restart refuses a Mac ticket while the Mac is away without changing it', async () => {
  const { db, system, options } = setup();
  const ticket = create(db);
  await start_ready_worker_step(ticket.id, options);
  db.write((tx) => {
    tx.run("UPDATE tickets SET locale='external',machine_id=? WHERE id=?", [
      ORIGINAL_MAC_MACHINE_ID,
      ticket.id,
    ]);
  });
  const before = read(db, ticket.id);
  const kill = vi.spyOn(system, 'kill');
  const configure = vi.fn();
  await expect(
    restart_worker(system, db, OWNER, ticket.id, {
      now: options.now,
      write_employee_configuration: configure,
    }),
  ).rejects.toMatchObject({
    code: 'validation',
    message: 'Waiting for Mac: restart this Ticket once it is back',
    detail: { ticket_id: ticket.id },
  });
  expect(kill).not.toHaveBeenCalled();
  expect(configure).not.toHaveBeenCalled();
  expect(read(db, ticket.id)).toEqual(before);
});
test.each([
  [
    'refused',
    () => new PromptDeliveryRefused({ refusal_reason: 'session_did_not_load' }),
    'queued',
  ],
  ['suppressed', () => new PromptDeliverySuppressed({ reason: 'test suppression' }), 'queued'],
  ['uncertain', () => new PromptDeliveryUncertain(), 'errored'],
  [
    'backend_did_not_start',
    () => new PromptDeliveryRefused({ refusal_reason: 'backend_did_not_start' }),
    'errored',
  ],
] as const)('delivery %s preserves its attempt outcome', async (_name, fate, expected_state) => {
  const { db, system, options } = setup();
  const ticket = create(db);
  vi.spyOn(system, 'send').mockImplementation(async (_id, _content, sent) => {
    if (sent.recording_receipt?.in_admission) {
      db.write((tx) => sent.recording_receipt!.in_admission!(tx, _id));
      sent.recording_receipt.admitted?.();
    }
    const claimed = read(db, ticket.id);
    expect(sent.sender_message_id).toBe(
      `worker_step_message_${ticket.id}:${claimed.step_attempt!.attempt_id}`,
    );
    expect(
      db.read((sql) =>
        sql.get(
          'SELECT opener_message_id,opener_dispatch FROM ticket_step_attempts WHERE attempt_id=?',
          [claimed.step_attempt!.attempt_id],
        ),
      ),
    ).toEqual({
      opener_message_id: sent.sender_message_id,
      opener_dispatch: 'dispatch_started',
    });
    return fate();
  });
  const result = await start_ready_worker_step(ticket.id, options);
  expect(result.started).toBe(false);
  expect(read(db, ticket.id).step_attempt?.state).toBe(expected_state);
  if (_name === 'backend_did_not_start') expect(read(db, ticket.id).conversation_id).not.toBeNull();
});
// The 30 Nov Vibestack case: an opener queued behind a running turn arrived after the Worker
// had moved on. A busy conversation now gets no opener and keeps the claim at rest.
test('an occupied conversation gets no step opener until its turn ends', async () => {
  const { db, system, options } = setup();
  const ticket = create(db);
  await start_ready_worker_step(ticket.id, options);
  const taken = read(db, ticket.id);
  requeue_step(db, ticket.id, taken);
  expect(await system.is_running(taken.conversation_id!)).toBe(true);
  expect((await start_ready_worker_step(ticket.id, options)).started).toBe(false);
  expect(read(db, ticket.id).step_attempt?.state).toBe('queued');
  expect(await system.held_prompts(taken.conversation_id!)).toHaveLength(0);
  system.complete_running_turn(taken.conversation_id!);
  expect((await start_ready_worker_step(ticket.id, options)).delivery_fate).toBe('started');
  expect(system.backend_prompt_writes(taken.conversation_id!)).toHaveLength(2);
  expect(read(db, ticket.id).step_attempt?.state).toBe('active');
});
test('start refusal releases a new link and the claim', async () => {
  const { db, system, options } = setup();
  const ticket = create(db);
  vi.spyOn(system, 'start_conversation').mockRejectedValue(new Error('start refused'));
  await start_ready_worker_step(ticket.id, options);
  expect(read(db, ticket.id)).toMatchObject({
    step_attempt: expect.objectContaining({ state: 'queued' }),
    conversation_id: null,
  });
});
test('late uncertainty cannot overwrite a newer claim', async () => {
  const { db, system, options } = setup();
  const ticket = create(db);
  vi.spyOn(system, 'send').mockImplementation(async () => {
    const taken = read(db, ticket.id);
    requeue_step(db, ticket.id, taken);
    start_step(db, ticket.id);
    return new PromptDeliveryUncertain();
  });
  await start_ready_worker_step(ticket.id, options);
  expect(read(db, ticket.id).step_attempt?.state).toBe('active');
});
test('a refused user-stage opener forgets its opener and permits a retry', async () => {
  const { db, system, options } = setup();
  const ticket = create(db, { worker_type: 'new_worker' });
  vi.spyOn(system, 'send').mockResolvedValue(
    new PromptDeliveryRefused({ refusal_reason: 'backend_did_not_start' }),
  );
  await start_ready_worker_step(ticket.id, options);
  expect(read(db, ticket.id).step_attempt?.state).toBe('queued');
});
test('an uncertain send-back blocks a refile and retries once in a fresh conversation', async () => {
  const { db, system, options } = setup();
  const ticket = create_ticket(db);
  expect((await start_ready_worker_step(ticket.id, options)).started).toBe(true);
  const id = read(db, ticket.id).conversation_id!;
  expect(system.backend_prompt_writes(id)[0]).toMatchObject({
    content: expect.arrayContaining([
      expect.objectContaining({
        text: expect.stringContaining('User approved the Brief proposal.'),
      }),
    ]),
  });
  const proposed = propose(db, read(db, ticket.id), 'Revise this proposal.');
  expect(
    db.write((tx) =>
      apply(
        tx,
        'decide',
        ticket.id,
        'test-reject',
        {
          decision: 'send_back',
          field: 'what_changes',
          proposal_id: proposed.proposal_id,
          message: 'Keep the note.',
        },
        OWNER,
        now,
      ),
    ).receipt?.outcome,
  ).toBe('applied');
  expect(() => propose(db, read(db, ticket.id), 'Too early.')).toThrow(
    'Delivery of the send-back reason is unconfirmed',
  );
  const starts = new AutomaticStartAdmission({ clock: () => 0 });
  Object.assign(system, { start_admission: starts });
  const register = vi.spyOn(starts, 'register_queued');
  // The opener is admitted and written, but its outcome is not known.
  const send = system.send.bind(system);
  vi.spyOn(system, 'send').mockImplementationOnce(async (...args) => {
    await send(...args);
    return new PromptDeliveryUncertain();
  });
  await start_ready_worker_step(ticket.id, options);
  expect(read(db, ticket.id).step_attempt?.state).toBe('errored');
  const opener = db.read(
    (sql) =>
      sql.get<{ opener_message_id: string }>(
        "SELECT opener_message_id FROM ticket_step_attempts WHERE ticket_id=? AND state='errored'",
        [ticket.id],
      )!.opener_message_id,
  );
  expect(register).toHaveBeenCalledWith({
    identity: opener,
    work_class: 'worker',
    destination: HOME_MACHINE_ID,
  });
  // The ledger holds the opener's outcome. Uncertain is never resent automatically.
  db.write((tx) =>
    tx.run(
      "INSERT INTO recipient_deliveries(submission_id,recipient_kind,recipient_id,conversation_id,generation,payload,state,attempt_id) VALUES (?,'ticket',?,?,'{}','{}','uncertain','attempt')",
      [`${id}:${opener}`, ticket.id, id],
    ),
  );
  expect(db.read((sql) => step_attempts.unresolved_notes(sql, ticket.id))).toHaveLength(1);
  expect((await start_ready_worker_step(ticket.id, options)).started).toBe(false);
  expect(() => propose(db, read(db, ticket.id), 'Receipt is uncertain.')).toThrow(
    'Delivery of the send-back reason is unconfirmed',
  );
  expect(system.backend_prompt_writes(id)).toHaveLength(2);
  const result = await restart_worker(system, db, OWNER, ticket.id, { now: options.now });
  expect(result.revision_restarted_in_fresh_conversation).toBe(true);
  await start_ready_worker_step(ticket.id, options);
  const fresh = read(db, ticket.id).conversation_id!;
  expect(fresh).not.toBe(id);
  expect(system.backend_prompt_writes(fresh)[0]!.text).toContain(
    `User sent back the What Changes proposal #${proposed.proposal_id} with this note:\nKeep the note.`,
  );
  expect(db.read((sql) => step_attempts.has_undelivered_notes(sql, ticket.id))).toBe(false);
  expect(propose(db, read(db, ticket.id), 'Revised.').pending_proposal?.body).toBe('Revised.');
});
// A legacy upgrade can leave the decision operation without its attempt note. A fresh Worker
// restart can recover the full prompt and attachments from the operation without an automatic replay.
test('an explicit restart recovers an archived send-back with no receipt evidence', async () => {
  const { db, system, options } = setup();
  const ticket = create_ticket(db);
  const files = { ...options, message_files: new ConversationMessageFiles(fixture_path(db)) };
  await start_ready_worker_step(ticket.id, files);
  const id = read(db, ticket.id).conversation_id!;
  const proposed = propose(db, read(db, ticket.id), 'Revise this proposal.');
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const command = {
    decision: 'send_back',
    field: 'what_changes',
    proposal_id: proposed.proposal_id,
    message: 'See the screenshot.',
    attachments: [{ piece: 'image', data: png, media_type: 'image/png', file_name: 'shot.png' }],
  };
  db.write((tx) => {
    apply_decision(tx, ticket.id, 'op-with-picture', command, OWNER, now);
    tx.run("UPDATE ticket_step_attempts SET decision_notes='[]' WHERE ticket_id=?", [ticket.id]);
  });
  const awaiting = read(db, ticket.id);
  expect(db.read((sql) => step_attempts.current_send_back(sql, awaiting))).toMatchObject({
    delivery: 'unknown',
    message: command.message,
  });
  expect(() => propose(db, read(db, ticket.id), 'Too early.')).toThrow(
    'Delivery of the send-back reason is unconfirmed',
  );
  expect((await start_ready_worker_step(ticket.id, files)).started).toBe(false);
  expect(system.backend_prompt_writes(id)).toHaveLength(1);
  await restart_worker(system, db, OWNER, ticket.id, { now: options.now });
  await start_ready_worker_step(ticket.id, files);
  const fresh = read(db, ticket.id).conversation_id!;
  const held = system.backend_prompt_writes(fresh)[0]!.content;
  expect(held).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ text: expect.stringContaining('See the screenshot.') }),
      expect.objectContaining({ media_type: 'image/png', file_name: 'shot.png' }),
    ]),
  );
});
// The old proposal path could close the attempt that held undelivered feedback. A subsequent
// send-back keeps that feedback in order and carries each decision once.
test('a later send-back carries stranded feedback in order and Done gets no wake', async () => {
  const { db, system, options } = setup();
  const ticket = create_ticket(db);
  await start_ready_worker_step(ticket.id, options);
  const id = read(db, ticket.id).conversation_id!;
  system.complete_running_turn(id);
  const original = propose(db, read(db, ticket.id), 'First revision.');
  db.write((tx) => {
    const send_back = (operation: string, proposal_id: number, message: string) =>
      apply(
        tx,
        'decide',
        ticket.id,
        operation,
        {
          decision: 'send_back',
          field: 'what_changes',
          proposal_id,
          message,
        },
        OWNER,
        now,
      ).receipt?.outcome;
    expect(send_back('first-note', original.proposal_id, 'First reason.')).toBe('applied');
    // Simulate the already parked refile from the old server.
    tx.run('UPDATE tickets SET pending_proposal=?,proposal_id=proposal_id+1 WHERE id=?', [
      JSON.stringify(original.pending_proposal),
      ticket.id,
    ]);
    step_attempts.close_open_attempt(tx, ticket.id, now);
    expect(send_back('second-note', original.proposal_id + 1, 'Second reason.')).toBe('applied');
  });
  const attempt_id = read(db, ticket.id).step_attempt!.attempt_id;
  const pending = db.read((sql) => step_attempts.decision_notes(sql, attempt_id));
  expect(pending.map((note) => note.operation_id)).toEqual(['first-note', 'second-note']);
  await start_ready_worker_step(ticket.id, options);
  const writes = system.backend_prompt_writes(id);
  expect(writes).toHaveLength(2);
  expect(writes[1]!.text).toContain(pending.map((note) => note.text).join('\n\n'));
  system.complete_running_turn(id);
  advance(db, read(db, ticket.id));
  await start_ready_worker_step(ticket.id, options);
  expect(system.backend_prompt_writes(id)).toHaveLength(2);
  // The approvals that reached Done opened no attempt, so their notes went nowhere.
  expect(read(db, ticket.id).step_attempt).toBeNull();
  expect(db.read((sql) => step_attempts.has_undelivered_notes(sql, ticket.id))).toBe(false);
});
test('poll hook, in-flight deduplication, and shutdown share one loop owner', async () => {
  const { db, system, options } = setup();
  const ticket = create(db);
  let held = true;
  const loop = mover(db, system, options, { before_poll: () => held });
  expect(await loop.poll_once()).toEqual([]);
  held = false;
  expect(await loop.poll_once()).toEqual([ticket.id]);
  expect(await loop.poll_once()).toEqual([]);
  await loop.drain();
  expect(await loop.poll_once()).toEqual([]);
  await loop.stop({ deadline: performance.now() / 1000 + 1 });
  expect(await loop.poll_once()).toEqual([]);
});

// The engine proof does not establish that readiness transfers its preparation
// reservation or that explicit starts bypass this automatic caller.
test('automatic preparation transfers the claim identity, refunds refusal, and exempts an explicit retry', async () => {
  const { db, system, options } = setup();
  const ticket = create(db);
  const starts = new AutomaticStartAdmission({ clock: () => 0 });
  Object.assign(system, { start_admission: starts });
  const prepare = vi.spyOn(starts, 'try_start');
  vi.spyOn(system, 'send').mockImplementation(async (_id, _content, sent) => {
    expect(starts.snapshots().map((entry) => entry.request.identity)).toEqual([
      sent.sender_message_id,
    ]);
    return new PromptDeliveryRefused({ refusal_reason: 'session_did_not_load' });
  });
  expect((await start_ready_worker_step(ticket.id, options)).delivery_fate).toBe('refused');
  expect(prepare).toHaveBeenCalledWith({
    identity: `worker-preparation:${ticket.id}`,
    work_class: 'worker',
    destination: HOME_MACHINE_ID,
  });
  expect(starts.snapshots()).toEqual([]);
  expect((await start_ready_worker_step(ticket.id, options)).delivery_fate).toBe(null);
  expect(read(db, ticket.id).step_attempt?.state).toBe('queued');
  vi.mocked(system.send).mockResolvedValue(new PromptDeliveryStarted());
  expect((await explicit_start(() => start_ready_worker_step(ticket.id, options))).started).toBe(
    true,
  );
  expect(prepare).toHaveBeenCalledTimes(2);
});

// Existing start cases do not hold asynchronous preparation open across polls.
// Reuse their in-memory conversations and SQLite source to prove that unrelated
// Tickets remain eligible without weakening per-Ticket task ownership.
test('blocked preparations do not cap hand-overs and retain per-Ticket ownership', async () => {
  const { db, system, options } = setup();
  const tickets = Array.from({ length: 4 }, () => create(db));
  for (const ticket of tickets) {
    await start_ready_worker_step(ticket.id, options);
    const taken = read(db, ticket.id);
    system.complete_running_turn(taken.conversation_id!);
    requeue_step(db, ticket.id, taken);
  }
  db.write((tx) => {
    for (const [index, ticket] of tickets.entries())
      tx.run('UPDATE tickets SET updated_at=? WHERE id=?', [now + index, ticket.id]);
    tx.run("UPDATE tickets SET locale='external',machine_id=? WHERE id=?", [
      ORIGINAL_MAC_MACHINE_ID,
      tickets[3]!.id,
    ]);
  });
  Object.assign(system, {
    start_admission: new AutomaticStartAdmission({ limit: 2, clock: () => 0 }),
  });
  vi.spyOn(readiness, 'is_ready_for_worker_step').mockReturnValue(true);
  const gate = new Deferred<void>();
  const running = vi.spyOn(system, 'is_running').mockImplementation(async () => {
    await gate.promise;
    return false;
  });
  const loop = mover(db, system, options);
  try {
    expect(await loop.poll_once()).toEqual([
      tickets[0]!.id,
      tickets[3]!.id,
      tickets[1]!.id,
      tickets[2]!.id,
    ]);
    await new Promise((resolve) => setImmediate(resolve));
    expect(running).toHaveBeenCalledTimes(4);
    expect(await loop.poll_once()).toEqual([]);
    gate.resolve();
    await loop.drain();
    running.mockRestore();
    expect(await loop.poll_once()).toContain(tickets[3]!.id);
    await loop.drain();
  } finally {
    gate.resolve();
    await loop.stop({ deadline: performance.now() / 1000 + 1 });
  }
});

test('the mover starts steps only with Worker readiness, and a commit wakes it', async () => {
  const { db, system, options } = setup();
  create(db);
  const base = {
    enable_worker_readiness: true,
    mover: {
      database: db,
      clock: new TestClock('2026-07-04T10:00:00+00:00'),
      conversation_system: system,
      assert_database_owned() {},
      workspace_context: { db_path: fixture_path(db), workspace_root: dirname(fixture_path(db)) },
    },
    steps: options,
  };
  expect(prepare_background_loops({ ...base, mover: null }).mover).toBeNull();
  const notices_only = prepare_background_loops({ ...base, enable_worker_readiness: false });
  expect(await notices_only.mover!.poll_once()).toEqual([]);
  await notices_only.stop({ deadline: performance.now() / 1000 + 1 });
  const loops = prepare_background_loops(base);
  const changes = new ChangeSignal();
  loops.start(60, changes);
  await new Promise((resolve) => setImmediate(resolve));
  await loops.mover!.settled();
  const next = create(db);
  changes.emit();
  await new Promise((resolve) => setTimeout(resolve, 10));
  await loops.mover!.settled();
  expect(read(db, next.id).step_attempt?.state).toBe('active');
  await loops.stop({ deadline: performance.now() / 1000 + 1 });
  const last = create(db);
  changes.emit();
  await new Promise((resolve) => setImmediate(resolve));
  expect(read(db, last.id).step_attempt?.state).toBe('queued');
});

// Risk: a compaction during the step's turn leaves the Worker without its guide, or tells it
// twice. The in-memory instrument reports no turns, so the test stamps the attempt's turn itself.
test('a compaction during the step turn steers one memory notice, once', async () => {
  const { db, system, options } = setup();
  const ticket = create(db);
  await start_ready_worker_step(ticket.id, options);
  const id = read(db, ticket.id).conversation_id!;
  const attempt_id = read(db, ticket.id).step_attempt!.attempt_id;
  db.write((tx) => {
    tx.run('UPDATE ticket_step_attempts SET turn_number=1 WHERE attempt_id=?', [attempt_id]);
    apply(tx, 'conversation_compacted', attempt_id, 1, 2, now);
  });
  const loop = mover(db, system, options);
  // A waiting step's notice goes in its next turn, so it never wakes an idle Worker.
  db.write((tx) =>
    tx.run("UPDATE ticket_step_attempts SET state='waiting' WHERE attempt_id=?", [attempt_id]),
  );
  expect(loop.send_memory_notices()).toEqual([]);
  db.write((tx) =>
    tx.run("UPDATE ticket_step_attempts SET state='active' WHERE attempt_id=?", [attempt_id]),
  );
  expect(loop.send_memory_notices()).toEqual([ticket.id]);
  await loop.drain();
  expect(system.backend_prompt_writes(id)).toHaveLength(2);
  expect(system.backend_prompt_writes(id)[1]).toMatchObject({
    mode: 'steer',
    content: expect.arrayContaining([
      expect.objectContaining({ text: expect.stringContaining('Your context was compacted') }),
    ]),
  });
  expect(loop.send_memory_notices()).toEqual([]);
  // A backlog and its end do not make the sent notice new again.
  for (const is_backlogged of [true, false])
    db.write((tx) =>
      data.set_ticket_backlog(tx, ticket.id, { is_backlogged, principal: OWNER, now }),
    );
  expect(loop.send_memory_notices()).toEqual([]);
  await loop.stop({ deadline: performance.now() / 1000 + 1 });
});

// Gap: normal drain cases cannot prove that a stalled provider permits loop shutdown.
test('loop stop aborts its observer immediately and retains raw start ownership past the deadline', async () => {
  const { db, system, options } = setup();
  const ticket = create(db);
  const path = fixture_path(db) + '.hung-dispatcher.lock';
  const owner = acquireLock(path)!;
  let entered!: () => void;
  const sending = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const provider = new Deferred<PromptDeliveryStarted>();
  vi.spyOn(system, 'send').mockImplementation(() => {
    entered();
    return provider.promise;
  });
  const loop = mover(db, system, options);
  void loop.poll_once();
  try {
    await sending;
    const departure = read(db, ticket.id);
    const abort = vi.spyOn(AbortController.prototype, 'abort');
    const stopping = loop.stop({ deadline: performance.now() / 1000 + 0.01 });
    expect(abort).toHaveBeenCalledOnce();
    await expect(stopping).rejects.toBeInstanceOf(ShutdownDeadlineExceeded);
    expect(acquireLock(path)).toBeNull();
    let actual_done = false;
    const actual = loop.settled().then(() => {
      actual_done = true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(actual_done).toBe(false);
    provider.resolve(new PromptDeliveryStarted());
    await actual;
    owner.close();
    const next = acquireLock(path);
    expect(next).not.toBeNull();
    next!.close();
    expect(read(db, ticket.id)).toMatchObject({
      conversation_id: departure.conversation_id,
      step_attempt: { attempt_id: departure.step_attempt!.attempt_id, state: 'active' },
    });
    expect(await loop.poll_once()).toEqual([]);
  } finally {
    provider.resolve(new PromptDeliveryStarted());
    await loop.stop({ deadline: performance.now() / 1000 + 1 }).catch((error: unknown) => {
      if (!(error instanceof ShutdownDeadlineExceeded)) throw error;
    });
    await loop.settled();
    owner.close();
  }
});

// The 30 Nov Vibestack case. An approval with the ceiling at Done travelled in an opener that
// waited behind the Worker's turn. In that turn the Worker reached Done, and the conversation
// then dropped the opener because the Ticket was finished. That drop is the end of the run.
test('a dropped opener after Done leaves the claim at rest with no error or notice', async () => {
  const { db, system, options } = setup();
  const ticket = create_ticket(db);
  await start_ready_worker_step(ticket.id, options);
  const opened = read(db, ticket.id);
  const opener = db.read((sql) =>
    sql.get<{ opener_message_id: string }>(
      'SELECT opener_message_id FROM ticket_step_attempts WHERE attempt_id=?',
      [opened.step_attempt!.attempt_id],
    ),
  )!.opener_message_id;
  advance(db, opened);
  expect(read(db, ticket.id).stage).toBe('done');
  db.write((tx) =>
    settle_recipient_event(
      tx,
      opened.conversation_id!,
      new PromptDiscardedEventPayload({
        content: [],
        sender_label: 'loop',
        sender_message_id: opener,
        sent_at_unix_milliseconds: null,
        sender: null,
        recipient: null,
        recovery_references: [],
        suppression_reason: 'need_ended',
        withdrawn_for_edit: false,
      }),
    ),
  );
  expect(read(db, ticket.id).step_attempt).toBeNull();
  expect(
    db.read((sql) =>
      sql.all("SELECT 1 FROM needs WHERE ticket_id=? AND kind='error_alert'", [ticket.id]),
    ),
  ).toEqual([]);
  void system;
});

// Gap: a saved upload token is not delivery. This reuses the existing Worker prompt fixture,
// streams video and binary bytes, pins the accepted decision beyond TTL, then reads the actual prompt files.
test('an attachment-only send-back retains streamed files through refusal, TTL, and a fresh Worker retry', async () => {
  const { VideoUploadService } = await import('../conversation/video_uploads/service.ts');
  const { readFileSync } = await import('node:fs');
  const { db, system, options } = setup();
  const ticket = create_ticket(db);
  let upload_now = now;
  const uploads = new VideoUploadService(db, fixture_path(db), {
    now: () => upload_now,
    disk_free_bytes: () => 20 * 1024 ** 3,
  });
  const files = {
    ...options,
    message_files: new ConversationMessageFiles(fixture_path(db)),
    upload_service: uploads,
  };
  await start_ready_worker_step(ticket.id, files);
  const id = read(db, ticket.id).conversation_id!;
  system.complete_running_turn(id);
  const proposed = propose(db, read(db, ticket.id), 'Revise the attachment surface.');
  const { create_video_fixture } = await import('../conversation/testing/video_fixture.ts');
  const video = create_video_fixture(dirname(fixture_path(db)));
  const expected = new Map([
    ['proof.mp4', readFileSync(video)],
    ['proof.bin', Buffer.from([0, 255, 7, 6, 5])],
  ]);
  const refs: { piece: 'attachment_upload'; upload_id: string }[] = [];
  for (const [filename, bytes] of expected) {
    const upload = uploads.reserve({
      destination: { kind: 'ticket', id: ticket.id, expected_conversation_id: id },
      filename,
      byte_count: bytes.length,
    });
    await uploads.transfer(
      upload.upload_id,
      (async function* () {
        yield bytes;
      })(),
    );
    refs.push({ piece: 'attachment_upload', upload_id: upload.upload_id });
  }
  const command = {
    decision: 'send_back',
    field: 'what_changes',
    proposal_id: proposed.proposal_id,
    message: '',
    attachments: refs,
  };
  const first = db.write((tx) =>
    apply_decision(tx, ticket.id, 'op-streams', command, OWNER, now, uploads),
  );
  expect(first.receipt?.outcome).toBe('applied');
  expect(read(db, ticket.id).pending_proposal).toBeNull();
  expect(
    db.write((tx) => apply_decision(tx, ticket.id, 'op-streams', command, OWNER, now, uploads)),
  ).toEqual(first);
  system.arm_backend_write_failure(id);
  const refused = await start_ready_worker_step(ticket.id, files);
  expect(refused.delivery_fate).toBe('refused');
  for (const ref of refs) {
    const retained = db.read((sql) =>
      sql.get<{ state: string; sender_message_id: string; conversation_id: null }>(
        'SELECT state,sender_message_id,conversation_id FROM conversation_video_uploads WHERE upload_id=?',
        [ref.upload_id],
      ),
    );
    expect(retained).toEqual({
      state: 'admitted',
      sender_message_id: 'decision-upload:op-streams',
      conversation_id: null,
    });
  }
  upload_now += 48 * 60 * 60;
  uploads.recover_and_cleanup();
  for (const ref of refs) expect(uploads.status(ref.upload_id).state).toBe('admitted');
  await restart_worker(system, db, OWNER, ticket.id, { now: () => now });
  await start_ready_worker_step(ticket.id, files);
  const retried_id = read(db, ticket.id).conversation_id!;
  expect(retried_id).not.toBe(id);
  const prompt = system.backend_prompt_writes(retried_id).at(-1)!;
  expect(prompt.text).toContain(
    `User sent back the What Changes proposal #${proposed.proposal_id}`,
  );
  for (const [filename, bytes] of expected) {
    const piece = prompt.content.find(
      (piece) => 'file_name' in piece && piece.file_name === filename,
    )!;
    expect(piece).toBeDefined();
    if (!('stored_file_id' in piece))
      throw new Error('Worker prompt omitted the managed file reference');
    expect(readFileSync(files.message_files.path_of(retried_id, piece.stored_file_id))).toEqual(
      bytes,
    );
  }
  for (const ref of refs) expect(uploads.status(ref.upload_id).state).toBe('linked');
});

// Gap: the reference system proves claim rules but cannot hold a native receipt.
// Reuse the real-record/scripted-process fixture to race kickoff with a correction.
test('a kickoff racing a steer shares admission order without releasing its claim at acceptance', async () => {
  const f = core_setup({ behavior: { barrier: 'kickoff' } });
  configure_conversation_start(f.database, {
    db_path: f.database_path,
    workspace_root: dirname(f.database_path),
  });
  const ticket = create(f.database);
  const options = {
    connect_database: () => f.database,
    conversation_system: f.core,
    worker_type_registry: configured_worker_type_registry(),
    now: () => now,
  };
  let finished = false;
  const kickoff = start_ready_worker_step(ticket.id, options).then((result) => {
    finished = true;
    return result;
  });
  const child = await f.child;
  await child.wait_for_barrier('kickoff');
  const accepted = new Deferred<void>();
  const correction = send_message(
    f.core,
    f.database,
    new TestClock(new Date(now * 1000).toISOString()),
    { principal: OWNER, conversationId: null },
    { kind: 'ticket', id: ticket.id },
    'correction',
    'steer',
    {
      sender_message_id: 'correction',
      recording_receipt: {
        sender_id: '',
        submission_id: 'correction',
        admitted: () => accepted.resolve(),
      },
    },
  );
  try {
    await accepted.promise;
    expect(finished).toBe(false);
    expect(read(f.database, ticket.id).step_attempt?.state).toBe('active');
    expect(
      f.database
        .read((sql) =>
          sql.all<{ payload: string }>(
            'SELECT payload FROM recipient_deliveries ORDER BY delivery_order',
          ),
        )
        .map((row) => JSON.parse(row.payload).sender_message_id),
    ).toEqual([expect.stringMatching(/^worker_step_message_/), 'correction']);
    expect((await start_ready_worker_step(ticket.id, options)).started).toBe(false);
    await child.release('kickoff');
    expect((await kickoff).started).toBe(true);
    await correction;
    expect((await child.inspect()).calls.filter((call) => call.command === 'steer')).toMatchObject([
      { arguments: { sender_content: [{ piece: 'text', text: 'correction' }] } },
    ]);
  } finally {
    await child.release('kickoff');
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});

// Gap: an ordinary send to a Done Ticket must retain its transcript and backend cursor
// when the previous child is gone. Reuse the Worker and scripted child fixtures.
test('a message to a Done Ticket resumes its existing Worker session', async () => {
  const f = core_setup({ core: { idle_child_stop_after_seconds: 0 } });
  configure_conversation_start(f.database, {
    db_path: f.database_path,
    workspace_root: dirname(f.database_path),
  });
  const db = f.database;
  const ticket = create(db);
  try {
    expect(
      (
        await start_ready_worker_step(ticket.id, {
          connect_database: () => db,
          conversation_system: f.core,
          worker_type_registry: configured_worker_type_registry(),
          now: () => now,
        })
      ).started,
    ).toBe(true);
    const id = read(db, ticket.id).conversation_id!;
    const child = await f.child;
    await child.emit(new VendorSessionCursorRebound({ vendor_session_cursor: 'same-session' }));
    await child.finish();
    await vi.waitFor(async () => expect(await f.core.is_running(id)).toBe(false));
    await f.core.sweep_idle_children();

    db.write((tx) => {
      tx.run("UPDATE tickets SET stage='done' WHERE id=?", [ticket.id]);
      tx.run('UPDATE ticket_workspace_lifecycle SET ended_at=? WHERE ticket_id=?', [
        now,
        ticket.id,
      ]);
    });
    const later = now + RETENTION_SECONDS + 1;
    const sent = await send_message(
      f.core,
      db,
      new TestClock(new Date(later * 1000).toISOString()),
      { principal: OWNER, conversationId: null },
      { kind: 'ticket', id: ticket.id },
      'follow up',
      'queue',
      { sender_message_id: 'follow-up' },
    );
    expect(sent.conversation_id).toBe(id);
    expect(read(db, ticket.id)).toMatchObject({ stage: 'done', conversation_id: id });
    expect(db.read(read_workspace_states).get(ticket.id)?.ended_at).toBe(later);
    expect(f.children).toHaveLength(2);
    expect((await f.children[1]!.inspect()).calls).toContainEqual(
      expect.objectContaining({
        command: 'start',
        arguments: expect.objectContaining({ vendor_session_cursor: 'same-session' }),
      }),
    );
    const prompts = f.store.read_events_after(id, 0).filter((row) => row.kind === 'prompt');
    expect(prompts).toHaveLength(2);
    expect(prompts[1]?.payload).toMatchObject({ sender_message_id: 'follow-up' });
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
});
