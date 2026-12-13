/** These risks are not reached by the core's no-participant recovery tests. */
import { afterEach, expect, test, vi } from 'vitest';
import {
  RECOVERY_PROMPT,
  recover_conversations,
  run_automatic_recovery,
} from '../conversation/deploy_interruptions/coordinator.ts';
import {
  ConversationStartRequest,
  PromptDeliveryMode,
  PromptDeliveryQueued,
  PromptDeliveryRefused,
  PromptDeliveryRefusalReason,
  PromptDeliveryStarted,
  PromptDeliveryUncertain,
  PromptDispatchDecision,
} from '../conversation/contracts.ts';
import {
  PromptDeliveryRefusedEventPayload,
  PromptDeliveryUncertainEventPayload,
  PromptDiscardedEventPayload,
} from '../conversation/events.ts';
import { text_message_content } from '../conversation/message_content.ts';
import { SqliteProcessConversationSystem } from '../conversation/system.ts';
import { deployment_participants } from '../conversation/deploy_interruptions/participants.ts';
import { Deferred } from '../core/deferred.ts';
import { SHUTDOWN_GRACE_SECONDS } from '../lifecycle/configuration.ts';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setup } from './conversation_core_fixture.ts';
import { accept, create, manager, now, propose, read } from './ticket_fixture.ts';
import { OWNER } from '../core/contracts.ts';
import type { Database, TransactionSql } from '../core/database/contracts.ts';
import { apply } from '../tickets/core/apply.ts';
import { may_start_turn } from '../tickets/data/index.ts';
import { pre_dispatch_validate } from '../needs/data.ts';
import { report_ticket_turns } from '../tickets/turn_reports.ts';
import { ticket_detail } from '../tickets/views.ts';
import { workspace_ticket } from '../tickets/workspace/views.ts';
import { set_phase } from '../conversation/runtime/state.ts';
import { register_workspace } from '../ticket_workspaces/data.ts';
import { configure_conversation_start } from '../runtime/conversation_start.ts';
import { worker_conversation_role_materials } from '../runtime/logic/conversation_start_resolution.ts';
import { canonical_ticket_execution_refusal } from '../tickets/execution_admission.ts';
import { HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { conversation_machine_refusal } from '../machines/conversation_machine.ts';
import { seed_machine_lease } from '../machines/testing/lease.ts';
import {
  reconcile,
  import_captured_turns,
  admit_bound_delivery,
  bind_delivery,
  settle_delivery,
  select_recoveries,
} from '../conversation/deploy_interruptions/data.ts';
import {
  interruption_identity,
  recovery_message_identity,
} from '../conversation/deploy_interruptions/identity.ts';
import {
  manifest_from_dict,
  read_manifests,
  write_manifest,
  manifest_root,
} from '../conversation/deploy_interruptions/files.ts';
import type { CaptureManifest } from '../conversation/deploy_interruptions/contracts.ts';
import { read_unresolved_turns } from '../conversation/deploy_interruptions/capture.ts';
const directories: string[] = [];
const worker_cores: SqliteProcessConversationSystem[] = [];
afterEach(async () => {
  for (const core of worker_cores.splice(0))
    await core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});
function manifest(overrides: Partial<CaptureManifest> = {}): CaptureManifest {
  return {
    version: 1,
    deployment_id: 'deploy',
    capture_id: 'capture',
    captured_at: 99,
    state: 'captured',
    detail: null,
    turns: [
      {
        conversation_id: 'core',
        turn_number: 1,
        occurrence_id: null,
        runtime_epoch: 'test-runtime',
        original_status: 'running',
        display_name: 'Work',
        owner_kind: 'unknown',
        owner_id: null,
      },
    ],
    ...overrides,
  };
}

function capture_interruption(tx: TransactionSql): void {
  tx.run(
    "INSERT INTO conversation_lifecycle_facts VALUES ('core','turn','1',1,'turn','running',NULL)",
  );
  reconcile(tx, [manifest()], now);
}

function link_ticket_workspace(database: Database): string {
  const ticket = create(database);
  database.write((tx) => {
    apply(tx, 'conversation_started', ticket.id, {
      conversation_id: 'core',
      backend: 'codex',
      model: 'model',
      reasoning_effort: null,
      now,
    });
    register_workspace(tx, ticket.id, 'core', {
      machine_id: HOME_MACHINE_ID,
      workspace_id: 'workspace',
    });
  });
  return ticket.id;
}

// Other recovery cases exercise a conversation with no open Ticket step. This fixture uses
// the same record participants as production for the cross-transaction attempt handoff.
async function interrupted_worker(duplicate_capture = false) {
  const directory = mkdtempSync(join(tmpdir(), 'worker-resume-'));
  directories.push(directory);
  const f = setup({
    record: {
      ...deployment_participants(join(directory, 'conversation.sqlite')),
      transaction_participant: (tx, transition) => report_ticket_turns(tx, transition, now),
      may_start_turn,
      pre_dispatch_validate: (tx, sender_message_id, now) =>
        new PromptDispatchDecision({
          sender_message_id,
          suppression_reason: pre_dispatch_validate(tx, sender_message_id, now),
        }),
    },
  });
  worker_cores.push(f.core);
  await f.start();
  const ticket_id = link_ticket_workspace(f.database);
  const manager_id = manager(f.database, 'Worker supervisor');
  const start_opener = (dispatch = true) =>
    f.database.write((tx) => {
      const step = apply(tx, 'start_step', ticket_id, { now, readiness_check: () => true })!;
      if (dispatch) apply(tx, 'opener_dispatched', step.attempt_id, now);
      return step;
    });
  const attempt = () =>
    f.database.read((sql) =>
      sql.get<{
        attempt_id: number;
        state: string;
        turn_number: number | null;
        error_reason: string | null;
      }>(
        "SELECT attempt_id,state,turn_number,error_reason FROM ticket_step_attempts WHERE ticket_id=? AND state!='closed'",
        [ticket_id],
      ),
    )!;
  const original = start_opener();
  expect(await f.send('Start the step', original.opener_message_id)).toBeInstanceOf(
    PromptDeliveryStarted,
  );
  expect(attempt().turn_number).toBe(1);
  f.database.write((tx) => {
    const turns = read_unresolved_turns(tx, { conversation_ids: ['core'] });
    expect(turns).toHaveLength(1);
    import_captured_turns(tx, manifest({ deployment_id: 'mac-process:new', turns }), {
      ended_by: 'A machine restart',
    });
    if (duplicate_capture)
      import_captured_turns(
        tx,
        manifest({ deployment_id: 'deploy:new', capture_id: 'duplicate', turns }),
        { ended_by: 'A deployment' },
      );
  });
  const state = f.core.conversation_state('core')!;
  await state.lock.run(async () => {
    await f.core.end_turn(state, state.running_turn!, 'interrupted', null);
    set_phase(state, 'idle');
  });
  const interruption = () =>
    f.database.read((sql) =>
      sql.get<{ recovery_state: string; detail: string; resume_attempt_id: number }>(
        'SELECT recovery_state,detail,resume_attempt_id FROM deploy_interruptions',
      ),
    )!;
  const resume_attempt_id = attempt().attempt_id;
  expect(attempt()).toMatchObject({ state: 'queued', turn_number: null });
  expect(interruption()).toMatchObject({ recovery_state: 'awaiting_action', resume_attempt_id });
  const message = (id: string, text: string) =>
    f.core.send('core', text_message_content(text), {
      sender: { kind: 'manager', id: manager_id },
      sender_label: 'Manager',
      sender_message_id: id,
      mode: PromptDeliveryMode.queue,
    });
  return {
    ...f,
    child: await f.child,
    ticket_id,
    attempt,
    interruption,
    start_opener,
    message,
    resume_attempt_id,
  };
}

test('a Manager message resumes the captured step and retires only its queued opener', async () => {
  const f = await interrupted_worker(true);
  // Suppression releases the reservation without giving up the resume.
  const intent = {
    kind: 'attempt',
    identity: 'prompt:9',
    turn_number: 9,
    operation: 'prompt',
    status: 'suppressed',
    provider_identity: null,
  } as const;
  f.database.write((tx) => {
    expect(admit_bound_delivery(tx, 'core', 9, null)).toContain('interruption context');
    expect(admit_bound_delivery(tx, 'core', 10, null)).toBeNull();
    settle_delivery(tx, 'core', [intent], { now });
  });
  expect(f.interruption().recovery_state).toBe('awaiting_action');

  await f.child.configure('write_prompt', { barrier: 'first-message' });
  const resumed = f.message('manager-first', 'Check the work already on disk.');
  await f.child.wait_for_barrier('first-message');
  const opener = f.start_opener();
  try {
    expect(
      await f.core.send('core', text_message_content('Automatic resume'), {
        sender_label: 'Panels',
        sender_message_id: opener.opener_message_id,
        mode: PromptDeliveryMode.queue,
      }),
    ).toBeInstanceOf(PromptDeliveryQueued);
    expect(await f.message('manager-second', 'One more detail.')).toBeInstanceOf(
      PromptDeliveryQueued,
    );
    expect(f.attempt()).toMatchObject({ state: 'active', turn_number: null });
  } finally {
    await f.child.release('first-message');
  }
  expect(await resumed).toBeInstanceOf(PromptDeliveryStarted);
  expect(f.attempt()).toMatchObject({
    attempt_id: f.resume_attempt_id,
    state: 'active',
    turn_number: 2,
  });
  expect(
    f.database.read((sql) =>
      sql.all('SELECT recovery_state,resume_attempt_id FROM deploy_interruptions'),
    ),
  ).toEqual([
    { recovery_state: 'resumed', resume_attempt_id: f.resume_attempt_id },
    { recovery_state: 'resumed', resume_attempt_id: f.resume_attempt_id },
  ]);
  expect(
    f.database.read((sql) =>
      sql.get("SELECT state,submission_id FROM needs WHERE ticket_id=? AND kind='step_opener'", [
        f.ticket_id,
      ]),
    ),
  ).toEqual({ state: 'done', submission_id: null });
  // A sender still preparing that opener can report it unsent after the receipt.
  f.database.write((tx) => apply(tx, 'opener_not_sent', opener.attempt_id, now));
  await f.child.finish();
  await vi.waitFor(() =>
    expect(f.store.sender_message_outcome('core', 'manager-second')).toMatchObject({
      kind: 'prompt',
    }),
  );
  expect(f.store.sender_message_outcome('core', opener.opener_message_id)).toMatchObject({
    kind: 'prompt_discarded',
    payload: { suppression_reason: 'need_ended' },
  });
  expect((await f.child.inspect()).delivered_text.slice(1)).toEqual([
    expect.stringMatching(/interruption context[\s\S]*Check the work already on disk/),
    expect.stringContaining('One more detail.'),
  ]);
  expect(f.attempt()).toMatchObject({
    attempt_id: f.resume_attempt_id,
    state: 'active',
    turn_number: 3,
  });
});

test('the automatic opener retains undelivered notes and can still resume the step', async () => {
  const f = await interrupted_worker();
  f.database.write((tx) => {
    tx.run('UPDATE ticket_step_attempts SET decision_notes=? WHERE attempt_id=?', [
      JSON.stringify([{ operation_id: 'decision', text: 'Keep these decision notes.' }]),
      f.resume_attempt_id,
    ]);
  });
  expect(await f.message('ordinary', 'What is the status?')).toBeInstanceOf(PromptDeliveryStarted);
  expect(f.interruption().recovery_state).toBe('awaiting_action');
  expect(f.attempt().state).toBe('queued');
  await f.child.finish();
  const unsent = f.start_opener(false);
  f.database.write((tx) => apply(tx, 'opener_not_sent', unsent.attempt_id, now));
  const opener = f.start_opener();
  expect(
    await f.send('Keep these decision notes. Automatic resume.', opener.opener_message_id),
  ).toBeInstanceOf(PromptDeliveryStarted);
  expect(f.interruption().recovery_state).toBe('resumed');
  expect(f.attempt()).toMatchObject({
    attempt_id: opener.attempt_id,
    state: 'active',
    turn_number: 3,
  });
  expect((await f.child.inspect()).delivered_text.slice(1)).toEqual([
    expect.stringContaining('What is the status?'),
    expect.stringMatching(/interruption context[\s\S]*Keep these decision notes/),
  ]);
});

test('a native command without the notice leaves the automatic resume available', async () => {
  const f = await interrupted_worker();
  await f.child.configure('write_prompt', { result: { composed_content_delivered: false } });
  expect(await f.message('compact', '/compact')).toBeInstanceOf(PromptDeliveryStarted);
  expect(f.attempt()).toMatchObject({ state: 'queued', error_reason: null });
  expect(f.interruption().recovery_state).toBe('awaiting_action');
  await f.child.finish();
  const opener = f.start_opener();
  expect(await f.send('Automatic resume', opener.opener_message_id)).toBeInstanceOf(
    PromptDeliveryStarted,
  );
  expect(f.interruption().recovery_state).toBe('resumed');
});

test.each(['replacement attempt', 'new stage'] as const)(
  'an ordinary message cannot restore a stale resume after a %s',
  async (change) => {
    const f = await interrupted_worker();
    if (change === 'replacement attempt') {
      f.database.write((tx) =>
        apply(tx, 'worker_restarted', f.ticket_id, { now, killed_conversation_id: null }),
      );
      expect(await f.message('ordinary', 'Check status.')).toBeInstanceOf(PromptDeliveryStarted);
      expect((await f.child.inspect()).delivered_text.at(-1)).not.toContain('interruption context');
      expect(f.interruption().recovery_state).toBe('awaiting_action');
    } else {
      await f.child.configure('write_prompt', { barrier: 'before-receipt' });
      const delivered = f.message('ordinary', 'Check status.');
      await f.child.wait_for_barrier('before-receipt');
      try {
        const proposed = propose(f.database, read(f.database, f.ticket_id), 'Scope.');
        accept(f.database, proposed, 'what_changes');
      } finally {
        await f.child.release('before-receipt');
      }
      expect(await delivered).toBeInstanceOf(PromptDeliveryStarted);
      expect(f.interruption()).toMatchObject({
        recovery_state: 'unable_to_resume',
        detail: expect.stringContaining('no longer holds the eligible resume attempt'),
      });
    }
    expect(f.attempt()).toMatchObject({ state: 'queued', turn_number: null });
    expect(f.attempt().attempt_id).not.toBe(f.resume_attempt_id);
  },
);

test.each([
  { adapter_error: 'PromptWriteRefused', reason: /refused \(write_to_backend_failed\)/ },
  { adapter_error: 'PromptWriteFailed', reason: /uncertain.*Provider lost its receipt/ },
])(
  'an interrupted Worker records one error on $adapter_error',
  async ({ adapter_error, reason }) => {
    const f = await interrupted_worker();
    const uncertain = adapter_error === 'PromptWriteFailed';
    await f.child.configure('write_prompt', {
      error: { name: adapter_error, message: 'Provider lost its receipt' },
      ...(uncertain ? { barrier: 'uncertain-receipt' } : {}),
    });
    const delivered = f.message('ordinary', 'Inspect before retry.');
    if (uncertain) {
      await f.child.wait_for_barrier('uncertain-receipt');
      try {
        f.database.write((tx) =>
          apply(tx, 'backlog', f.ticket_id, { is_backlogged: true, principal: OWNER, now }),
        );
      } finally {
        await f.child.release('uncertain-receipt');
      }
    }
    expect(await delivered).toBeInstanceOf(
      uncertain ? PromptDeliveryUncertain : PromptDeliveryRefused,
    );
    expect(f.interruption().recovery_state).toBe('unable_to_resume');
    expect(f.attempt()).toMatchObject({
      attempt_id: f.resume_attempt_id,
      state: 'errored',
      turn_number: null,
      error_reason: expect.stringMatching(reason),
    });
    // Reconciliation cannot duplicate the notice. A repeated uncertain send cannot replay the prompt.
    f.database.write((tx) => reconcile(tx, [], now));
    if (uncertain)
      expect(await f.message('ordinary', 'Inspect before retry.')).toBeInstanceOf(
        PromptDeliveryUncertain,
      );
    f.database.read((sql) => {
      expect(ticket_detail(sql, f.ticket_id, now).worker_error_reason).toMatch(reason);
      expect(workspace_ticket(sql, f.ticket_id)).toMatchObject({
        worker_error_reason: expect.stringMatching(reason),
      });
      expect(
        sql.all(
          "SELECT recipient_kind,summary FROM needs WHERE ticket_id=? AND kind='error_alert'",
          [f.ticket_id],
        ),
      ).toEqual([{ recipient_kind: 'chief', summary: expect.stringMatching(reason) }]);
    });
  },
);

test.each([true, false])(
  'reconciliation keeps a recovery intent only when its pending native command is retained: %s',
  async (retained) => {
    const f = await interrupted_worker();
    await f.child.configure('write_prompt', { barrier: 'pending-receipt' });
    const delivered = f.message('ordinary', 'Inspect before retry.');
    await f.child.wait_for_barrier('pending-receipt');
    try {
      f.database.write((tx) =>
        reconcile(
          tx,
          [],
          now,
          new Map(
            retained
              ? [
                  [
                    'core',
                    {
                      turn_number: 2,
                      executor_process_current: true,
                      prompt_admission_pending: true,
                    },
                  ],
                ]
              : [],
          ),
        ),
      );
      expect(f.interruption().recovery_state).toBe(
        retained ? 'awaiting_action' : 'unable_to_resume',
      );
    } finally {
      await f.child.release('pending-receipt');
    }
    expect(await delivered).toBeInstanceOf(PromptDeliveryStarted);
    expect(f.interruption().recovery_state).toBe(retained ? 'resumed' : 'unable_to_resume');
    expect(f.attempt()).toMatchObject({
      attempt_id: f.resume_attempt_id,
      state: retained ? 'active' : 'errored',
      turn_number: retained ? 2 : null,
    });
  },
);

test('replaying a legacy recovery send returns the stored refusal without a second event', async () => {
  const f = setup();
  const content = text_message_content(RECOVERY_PROMPT);
  const refusal_reason = PromptDeliveryRefusalReason.write_to_backend_failed;
  const options = {
    sender_label: 'Panels deployment recovery',
    sender_message_id: 'legacy-recovery',
    mode: PromptDeliveryMode.queue,
    record_refusal: true,
    recovery_references: [{ interruption_id: 'first' }, { interruption_id: 'second' }],
  };
  try {
    await f.start();
    await f.core.record_events_transaction('core', () => ({
      value: undefined,
      payloads: [new PromptDeliveryRefusedEventPayload({ ...options, content, refusal_reason })],
    }));
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  }
  f.database.write((tx) =>
    tx.run(
      "UPDATE conversation_events SET payload=json_set(payload,'$.recovery_references[0].expected_stage','needs_implementation') " +
        "WHERE conversation_id='core' AND kind='prompt_delivery_refused'",
    ),
  );
  const restarted = setup({ restart_of: f.database });
  try {
    const before = restarted.store.read_events_after('core', 0);
    expect(before).toHaveLength(1);
    expect(await restarted.core.send('core', content, options)).toEqual(
      new PromptDeliveryRefused({ refusal_reason }),
    );
    await expect(
      restarted.core.send('core', text_message_content('different body'), options),
    ).rejects.toThrow('sender_message_id already names a different message');
    for (const recovery_references of [
      [{ interruption_id: 'first' }, { interruption_id: 'different' }],
      [...options.recovery_references].reverse(),
      options.recovery_references.slice(0, 1),
    ]) {
      await expect(
        restarted.core.send('core', content, { ...options, recovery_references }),
      ).rejects.toThrow('sender_message_id already names a different message');
    }
    expect(restarted.children).toHaveLength(0);
    expect(restarted.store.read_events_after('core', 0)).toEqual(before);
  } finally {
    await restarted.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  }
});

test('startup closes a deleted Ticket’s retained interruption once and preserves its history', async () => {
  const f = setup();
  try {
    await f.start();
    const ticket_id = link_ticket_workspace(f.database);
    await f.core.record_events_transaction('core', () => ({
      value: undefined,
      payloads: [
        new PromptDeliveryUncertainEventPayload({
          content: text_message_content('Original work'),
          mode: PromptDeliveryMode.queue,
          sender_label: 'Owner',
          sender_message_id: 'original-prompt',
        }),
      ],
    }));
    f.database.write((tx) => {
      capture_interruption(tx);
      apply(tx, 'delete', ticket_id, { principal: OWNER, now });
    });
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  }
  const restarted = setup({
    restart_of: f.database,
    record: deployment_participants(f.database_path),
  });
  try {
    const history = restarted.store.read_events_after('core', 0);
    const interruption = () =>
      f.database.read((sql) =>
        sql.get('SELECT owner_kind,recovery_state,detail FROM deploy_interruptions'),
      );
    expect(interruption()).toMatchObject({
      owner_kind: 'unknown',
      recovery_state: 'awaiting_action',
    });
    expect(f.database.read(select_recoveries).has('core')).toBe(false);
    await restarted.store.prepare_reconciliation(new Map());
    f.database.write((tx) => restarted.store.reconcile_in_transaction(tx, new Map()));
    const closed = interruption();
    expect(closed).toMatchObject({ owner_kind: 'unknown', recovery_state: 'closed' });
    f.database.write((tx) => reconcile(tx, [], now));
    expect(interruption()).toEqual(closed);
    const send = vi.spyOn(restarted.core, 'send');
    await run_automatic_recovery(restarted.core, f.database);
    await recover_conversations(restarted.core, f.database, { conversation_ids: ['core'] });
    expect(send).not.toHaveBeenCalled();
    expect(restarted.children).toHaveLength(0);
    expect(restarted.store.read_events_after('core', 0)).toEqual(history);
  } finally {
    await restarted.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  }
});

test('deletion after selection blocks the recovery send and dispatch of a stale prompt', async () => {
  const record_path = mkdtempSync(join(tmpdir(), 'recovery-dispatch-'));
  directories.push(record_path);
  const f = setup({ record: deployment_participants(join(record_path, 'test.sqlite')) });
  try {
    await f.start();
    f.database.write(capture_interruption);
    const references = f.database.read(select_recoveries).get('core')!;
    const request = f.core.automatic_start_request.bind(f.core);
    const requests = vi
      .spyOn(f.core, 'automatic_start_request')
      .mockImplementation(async (...args) => {
        const start = await request(...args);
        // The first request classifies this candidate. The second runs just before the send.
        if (requests.mock.calls.length === 2) {
          const ticket_id = link_ticket_workspace(f.database);
          f.database.write((tx) => apply(tx, 'delete', ticket_id, { principal: OWNER, now }));
        }
        return start;
      });
    const send = vi.spyOn(f.core, 'send');
    await recover_conversations(f.core, f.database, { startup: true });
    expect(requests).toHaveBeenCalledTimes(2);
    expect(send).not.toHaveBeenCalled();
    expect(f.children).toHaveLength(0);
    const { decisions } = f.store.admit_sender_messages(
      'core',
      [
        new PromptDiscardedEventPayload({
          content: text_message_content(RECOVERY_PROMPT),
          sender_label: 'Panels deployment recovery',
          sender_message_id: recovery_message_identity(
            references.map((ref) => ref.interruption_id),
          ),
          recovery_references: references,
        }),
      ],
      { recovery_turn_number: 2 },
    );
    expect(decisions[0]?.suppression_reason).toBe('the Ticket was deleted');
    expect(
      f.database.read((sql) => sql.all('SELECT * FROM deploy_interruption_deliveries')),
    ).toEqual([]);
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  }
});

test('a deleted legacy Ticket can be identified by its recorded Worker identity', async () => {
  const f = setup();
  try {
    const ticket = create(f.database);
    await f.core.start_conversation(
      new ConversationStartRequest({
        conversation_id: 'core',
        model: 'model',
        role_materials: worker_conversation_role_materials(ticket.id),
      }),
    );
    f.database.write((tx) => {
      capture_interruption(tx);
      apply(tx, 'delete', ticket.id, { principal: OWNER, now });
      reconcile(tx, [], now);
    });
    expect(f.database.read(select_recoveries).size).toBe(0);
    expect(
      f.database.read((sql) => sql.get('SELECT recovery_state FROM deploy_interruptions')),
    ).toEqual({ recovery_state: 'closed' });
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  }
});

test('startup imports legacy epoch evidence before rotation and never reimports the turn', async () => {
  const f = setup();
  try {
    await f.start();
    f.database.write((tx) =>
      tx.run(
        "INSERT INTO conversation_lifecycle_facts VALUES ('core','turn','1',1,'turn','running',NULL)",
      ),
    );
    const capture = manifest();
    f.database.write((tx) => reconcile(tx, [capture], now));
    expect(
      f.database.read((sql) =>
        sql.get('SELECT exact_match,recovery_state FROM deploy_interruptions'),
      ),
    ).toEqual({ exact_match: 1, recovery_state: 'awaiting_action' });
    expect(
      f.database.read(
        (sql) => sql.get<{ epoch: string }>('SELECT epoch FROM conversation_runtime_epoch')!.epoch,
      ),
    ).not.toBe('test-runtime');
    f.database.write((tx) => reconcile(tx, [capture], now));
    expect(
      f.database.read((sql) => sql.all('SELECT interruption_id FROM deploy_interruptions')),
    ).toHaveLength(1);
    const references = f.database.read(select_recoveries).get('core')!;
    expect(references).toEqual([
      { interruption_id: interruption_identity(capture, capture.turns[0]) },
    ]);
    f.database.write((tx) =>
      bind_delivery(
        tx,
        'core',
        2,
        references,
        new Map([[references[0].interruption_id, 'recovery']]),
      ),
    );
    expect(
      f.database.read((sql) => sql.get('SELECT status FROM deploy_interruption_deliveries')),
    ).toEqual({ status: 'intent' });
    f.database.write((tx) =>
      settle_delivery(
        tx,
        'core',
        [
          {
            kind: 'attempt',
            identity: 'prompt:2',
            turn_number: 2,
            operation: 'prompt',
            status: 'suppressed',
            provider_identity: null,
          },
        ],
        { now },
      ),
    );
    expect(
      f.database.read((sql) => sql.all('SELECT * FROM deploy_interruption_deliveries')),
    ).toEqual([]);
    expect(f.database.read(select_recoveries).size).toBe(1);
    link_ticket_workspace(f.database);
    expect(f.database.read(select_recoveries).size).toBe(0);
    expect(f.database.write((tx) => admit_bound_delivery(tx, 'core', 3, null))).toContain(
      '[Panels deployment interruption context]',
    );
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  }
});
test('lost wire intent becomes unknown at restart and cannot automatically resume', async () => {
  const f = setup();
  try {
    await f.start();
    f.database.write((tx) =>
      tx.run(
        "INSERT INTO conversation_lifecycle_facts VALUES ('core','turn','1',1,'turn','running',NULL)",
      ),
    );
    f.database.write((tx) => reconcile(tx, [manifest()], now));
    f.database.write((tx) => bind_delivery(tx, 'core', 2));
    f.database.write((tx) => reconcile(tx, [], now));
    expect(
      f.database.read((sql) => sql.get('SELECT status FROM deploy_interruption_deliveries')),
    ).toEqual({ status: 'unknown' });
    expect(f.database.read(select_recoveries).size).toBe(0);
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  }
});
test('invalid and symlink capture evidence stays unavailable rather than zero interrupted turns', () => {
  const directory = mkdtempSync(join(tmpdir(), 'capture-evidence-'));
  directories.push(directory);
  const db = join(directory, 'test.sqlite');
  write_manifest(db, manifest());
  const folder = join(manifest_root(db), 'deploy');
  writeFileSync(join(folder, 'bad.json'), '{');
  const external = join(directory, 'external.json');
  writeFileSync(external, JSON.stringify(manifest({ capture_id: 'linked' })));
  symlinkSync(external, join(folder, 'linked.json'));
  mkdirSync(join(folder, 'directory.json'));
  expect(read_manifests(db).map((row) => [row.capture_id, row.state])).toEqual([
    ['bad', 'unavailable'],
    ['capture', 'captured'],
    ['directory', 'unavailable'],
    ['linked', 'unavailable'],
  ]);
  expect(() =>
    manifest_from_dict({ ...manifest(), turns: [{ ...manifest().turns[0], turn_number: true }] }),
  ).toThrow('invalid capture integer');
  expect(() => manifest_from_dict({ ...manifest(), state: 'unavailable' })).toThrow(
    'invalid captured turns',
  );
});

test.each(['started', 'refused', 'unknown', 'context_not_delivered'] as const)(
  'a lost-task notice arrives first after a Mac interruption: %s',
  async (outcome) => {
    const directory = mkdtempSync(join(tmpdir(), 'mac-interruption-'));
    directories.push(directory);
    const f = setup({
      record: deployment_participants(join(directory, 'conversation.sqlite')),
      behavior:
        outcome === 'refused' || outcome === 'unknown'
          ? {
              error: {
                name: outcome === 'refused' ? 'PromptWriteRefused' : 'PromptWriteFailed',
                message: 'Test delivery failure',
              },
            }
          : outcome === 'context_not_delivered'
            ? { result: { composed_content_delivered: false } }
            : outcome === 'started'
              ? { barrier: 'lost-task-receipt' }
              : undefined,
    });
    await f.start();
    await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
    const capture = manifest({ deployment_id: 'mac-process:new' });
    f.database.write((tx) => {
      tx.run(
        "INSERT INTO conversation_lifecycle_facts VALUES ('core','turn','1',1,'turn','running',NULL)",
      );
      tx.run("INSERT INTO conversation_background_tasks VALUES ('core','lost','Background job')");
      import_captured_turns(tx, capture, { ended_by: 'A machine restart' });
    });
    const core = new SqliteProcessConversationSystem(f.core.options);
    try {
      const references = f.database.read(select_recoveries).get('core')!;
      const recovery_id = recovery_message_identity(references.map((ref) => ref.interruption_id));
      await core.tell_agents_of_background_tasks_lost_at_restart();
      if (outcome === 'started') {
        const child = await f.child;
        await child.wait_for_barrier('lost-task-receipt');
        const acquire = vi.spyOn(core, 'acquire_settled');
        const explicit = core.send('core', text_message_content(RECOVERY_PROMPT), {
          sender_label: 'Panels deployment recovery',
          mode: PromptDeliveryMode.send_now,
          recovery_references: references,
          sender_message_id: recovery_id,
        });
        try {
          await vi.waitFor(() => expect(acquire).toHaveBeenCalled());
        } finally {
          await child.release('lost-task-receipt');
        }
        expect(await explicit).toBeInstanceOf(PromptDeliveryQueued);
        expect((await child.inspect()).calls.map((call) => call.command)).not.toContain(
          'cancel_running_turn',
        );
      }
      const delivery = () =>
        f.database.read((sql) => sql.get('SELECT status FROM deploy_interruption_deliveries'));
      const recovery_state = () =>
        f.database.read((sql) => sql.get('SELECT recovery_state FROM deploy_interruptions'));
      {
        await vi.waitFor(() => expect(delivery()).toEqual({ status: outcome }));
        if (outcome === 'started') {
          expect(await core.is_running('core')).toBe(true);
          expect(recovery_state()).toEqual({ recovery_state: 'resumed' });
          const child = await f.child;
          expect((await child.inspect()).delivered_text).toEqual([
            expect.stringMatching(/interruption context[\s\S]*Background job/),
          ]);
          await child.finish();
          await child.flush_events();
          await vi.waitFor(() =>
            expect(f.store.sender_message_outcome('core', recovery_id)).toMatchObject({
              kind: 'prompt_discarded',
            }),
          );
          // The discard is recorded before the stop finishes and saves its final snapshot.
          await core.wait_until_quiescent();
          const calls = child.last_observation?.calls;
          expect(calls?.at(-1)?.command).toBe('stop');
          expect(calls?.filter((call) => call.command === 'write_prompt')).toHaveLength(1);
        } else {
          expect(recovery_state()).toEqual({ recovery_state: 'unable_to_resume' });
          expect(f.database.read(select_recoveries).size).toBe(0);
        }
      }
      if (outcome === 'started' || outcome === 'unknown') {
        const ticket_id = link_ticket_workspace(f.database);
        f.database.write((tx) => {
          apply(tx, 'delete', ticket_id, { principal: OWNER, now });
          reconcile(tx, [], now);
        });
        expect(delivery()).toEqual({ status: outcome });
        expect(recovery_state()).toEqual({
          recovery_state: outcome === 'started' ? 'resumed' : 'closed',
        });
      }
    } finally {
      await core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
    }
  },
);

test('restart reports only the task IDs captured before this process starts work', async () => {
  const f = setup();
  await f.start();
  await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  f.database.write((tx) =>
    tx.run("INSERT INTO conversation_background_tasks VALUES ('core','old','Old task')"),
  );
  const core = new (await import('../conversation/system.ts')).SqliteProcessConversationSystem(
    f.core.options,
  );
  let admit = false;
  const attempted: string[] = [];
  const try_start = core.start_admission.try_start.bind(core.start_admission);
  vi.spyOn(core.start_admission, 'try_start').mockImplementation((request) => {
    attempted.push(request.identity);
    return admit && try_start(request);
  });
  vi.spyOn(core.start_admission, 'poll_delay').mockReturnValue(0.005);
  try {
    f.database.write((tx) =>
      tx.run("INSERT INTO conversation_background_tasks VALUES ('core','new','New task')"),
    );
    await core.tell_agents_of_background_tasks_lost_at_restart();
    await vi.waitFor(() => expect(attempted.length).toBeGreaterThan(0));
    expect(f.store.read_events_after('core', 0)).toHaveLength(0);
    admit = true;
    await Promise.all([...core.conversations.get('core')!.settlement_tasks]);
    expect(
      f.database.read((sql) =>
        sql.all('SELECT task_id FROM conversation_background_tasks ORDER BY task_id'),
      ),
    ).toEqual([{ task_id: 'new' }]);
    const first = f.store.read_events_after('core', 0).filter((event) => event.kind === 'prompt');
    expect(JSON.stringify(first)).toContain('Old task');
    expect(JSON.stringify(first)).not.toContain('New task');
    expect(new Set(attempted).size).toBe(1);
    expect(attempted[0]).toMatch(/^lost-background:core:[0-9a-f]{32}$/);
    expect((first[0]!.payload as { sender_message_id: string }).sender_message_id).toBe(
      attempted[0],
    );
    await core.tell_agents_of_background_tasks_lost_at_restart();
    expect(
      f.store.read_events_after('core', 0).filter((event) => event.kind === 'prompt'),
    ).toHaveLength(1);
  } finally {
    await core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  }
});

// A deferred notice owns one scanner, not a sleeping producer that survives shutdown.
test('shutdown drops a deferred lost-task notice before database ownership ends', async () => {
  const f = setup();
  await f.start();
  await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  f.database.write((tx) =>
    tx.run("INSERT INTO conversation_background_tasks VALUES ('core','old','Old task')"),
  );
  const core = new (await import('../conversation/system.ts')).SqliteProcessConversationSystem(
    f.core.options,
  );
  const attempted: string[] = [];
  vi.spyOn(core.start_admission, 'try_start').mockImplementation((request) => {
    attempted.push(request.identity);
    return false;
  });
  const finish = vi.spyOn(core.start_admission, 'finish_unbound');
  try {
    await core.tell_agents_of_background_tasks_lost_at_restart();
    await vi.waitFor(() => expect(attempted.length).toBeGreaterThan(0));
  } finally {
    await core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
    await core.settled();
  }
  expect(finish).toHaveBeenCalledWith(attempted[0]);
  expect(core.conversations.get('core')!.settlement_tasks.size).toBe(0);
  expect(f.store.read_events_after('core', 0)).toHaveLength(0);
});

// Startup recovery must release admission when Update closes starts during a pass.
test('startup recovery leaves admission available to the update after a refused send', async () => {
  const f = setup();
  try {
    await f.start();
    f.database.write((tx) => {
      tx.run(
        "INSERT INTO conversation_lifecycle_facts VALUES ('core','turn','1',1,'turn','running',NULL)",
      );
      reconcile(tx, [manifest()], now);
    });
    expect(f.database.read(select_recoveries).size).toBe(1);
    const send = f.core.send.bind(f.core);
    const offered = vi.spyOn(f.core, 'send').mockImplementation((...args) => {
      expect(f.core.write_admission.active).toBe(true);
      f.core.write_admission.close('update', 'sends_closed');
      return send(...args);
    });
    await recover_conversations(f.core, f.database, { startup: true });
    expect(offered).toHaveBeenCalledTimes(1);
    expect(f.core.write_admission.active).toBe(false);
    f.core.write_admission.close('update', 'sealed');
    await recover_conversations(f.core, f.database, { startup: true });
    expect(offered).toHaveBeenCalledTimes(1);
    expect(f.database.read(select_recoveries).size).toBe(1);
    expect(f.children).toHaveLength(0);
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  }
});

// The application owns cancellation of its real pacing wait, so shutdown cannot wait sixty seconds.
test('core shutdown cancels a recovery backoff through its existing signal', async () => {
  const f = setup();
  const attempted = new Deferred<void>();
  await f.start();
  f.database.write((tx) => {
    tx.run(
      "INSERT INTO conversation_lifecycle_facts VALUES ('core','turn','1',1,'turn','running',NULL)",
    );
    reconcile(tx, [manifest()], now);
  });
  f.core.start_admission.configure_destinations(() => false);
  const try_start = f.core.start_admission.try_start.bind(f.core.start_admission);
  vi.spyOn(f.core.start_admission, 'try_start').mockImplementation((request) => {
    const result = try_start(request);
    attempted.resolve();
    return result;
  });
  const recovered = recover_conversations(f.core, f.database, {
    startup: true,
    signal: f.core.shutdown_signal,
  }).catch((error: unknown) => error);
  await attempted.promise;
  await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  expect(await recovered).toMatchObject({ name: 'AbortError' });
  expect(f.core.write_admission.active).toBe(false);
  expect(f.children).toHaveLength(0);
});

// A policy refusal after pacing cannot strand the prior unbound admission request.
test('recovery releases its deferred reservation when execution becomes unavailable', async () => {
  const f = setup();
  try {
    await f.start();
    const ticket = create(f.database);
    configure_conversation_start(f.database, {
      db_path: f.database_path,
      workspace_root: null,
      execution_refusal: canonical_ticket_execution_refusal,
    });
    f.database.write((tx) => {
      tx.run(
        "INSERT INTO conversation_lifecycle_facts VALUES ('core','turn','1',1,'turn','running',NULL)",
      );
      reconcile(tx, [manifest()], now);
    });
    f.core.start_admission.configure_destinations(() => false);
    const try_start = f.core.start_admission.try_start.bind(f.core.start_admission);
    const attempted = vi
      .spyOn(f.core.start_admission, 'try_start')
      .mockImplementation((request) => {
        expect(try_start(request)).toBe(false);
        expect(f.core.start_admission.snapshots()).toHaveLength(1);
        f.database.write((tx) => {
          tx.run(
            "UPDATE tickets SET conversation_id='core',locale='external',machine_id=? WHERE id=?",
            [ORIGINAL_MAC_MACHINE_ID, ticket.id],
          );
          tx.run("INSERT INTO ticket_conversations VALUES ('core',?)", [ticket.id]);
        });
        return false;
      });
    await recover_conversations(f.core, f.database, { startup: true });
    expect(attempted).toHaveBeenCalledTimes(1);
    expect(f.core.start_admission.snapshots()).toEqual([]);
    expect(f.children).toHaveLength(0);
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  }
});

// Gap: at the switch the server starts before its own machine code joins. Without a wait, the
// Chief's or another non-Ticket turn spent its recovery prompt on an absent machine.
test('a non-Ticket recovery waits while its machine is away and runs once it returns', async () => {
  const f = setup();
  try {
    await f.start();
    configure_conversation_start(f.database, {
      db_path: f.database_path,
      workspace_root: null,
      execution_refusal: canonical_ticket_execution_refusal,
      conversation_refusal: conversation_machine_refusal,
    });
    f.database.write((tx) => {
      tx.run('DELETE FROM machine_presence WHERE machine_id=?', [HOME_MACHINE_ID]);
      tx.run(
        "INSERT INTO conversation_lifecycle_facts VALUES ('core','turn','1',1,'turn','running',NULL)",
      );
      reconcile(tx, [manifest()], now);
    });
    await recover_conversations(f.core, f.database, { startup: true });
    expect(f.children).toHaveLength(0);
    const references = f.database.read(select_recoveries).get('core')!;
    const identity = recovery_message_identity(references.map((ref) => ref.interruption_id));
    f.database.write((tx) => seed_machine_lease(tx, HOME_MACHINE_ID));
    await recover_conversations(f.core, f.database, { conversation_ids: ['core'] });
    const before = f.store.read_events_after('core', 0);
    expect(
      await f.core.send('core', text_message_content(RECOVERY_PROMPT), {
        sender_label: 'Panels deployment recovery',
        sender_message_id: identity,
        recovery_references: references,
      }),
    ).toBeInstanceOf(PromptDeliveryStarted);
    expect(f.store.read_events_after('core', 0)).toEqual(before);
    expect(f.children).toHaveLength(1);
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  }
});
