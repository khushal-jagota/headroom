/** These risks are not reached by the core's no-participant recovery tests. */
import { afterEach, expect, test, vi } from 'vitest';
import {
  RECOVERY_PROMPT,
  recover_conversations,
} from '../conversation/deploy_interruptions/coordinator.ts';
import {
  PromptDeliveryMode,
  PromptDeliveryQueued,
  PromptDeliveryRefused,
} from '../conversation/contracts.ts';
import { text_message_content } from '../conversation/message_content.ts';
import { SqliteProcessConversationSystem } from '../conversation/system.ts';
import { deployment_participants } from '../conversation/deploy_interruptions/participants.ts';
import { ticketStatusLabel } from '../tickets/logic/status_presentation.ts';
import { Deferred } from '../core/deferred.ts';
import { SHUTDOWN_GRACE_SECONDS } from '../lifecycle/configuration.ts';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setup } from './conversation_core_fixture.ts';
import { configure_conversation_start } from '../runtime/conversation_start.ts';
import { canonical_ticket_execution_refusal } from '../tickets/execution_admission.ts';
import { HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { conversation_machine_refusal } from '../machines/conversation_machine.ts';
import { seed_machine_lease } from '../machines/testing/lease.ts';
import { create, read } from './ticket_fixture.ts';
import {
  reconcile,
  import_captured_turns,
  bind_delivery,
  settle_delivery,
  select_recoveries,
  admit_recovery,
  report_recovery_failure,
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
const directories: string[] = [];
afterEach(() => {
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
        attempt_id: null,
        attempt_state: null,
      },
    ],
    ...overrides,
  };
}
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
    f.database.write((tx) => reconcile(tx, [capture], 100));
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
    f.database.write((tx) => reconcile(tx, [capture], 101));
    expect(
      f.database.read((sql) => sql.all('SELECT interruption_id FROM deploy_interruptions')),
    ).toHaveLength(1);
    const references = f.database.read(select_recoveries).get('core')!;
    expect(references).toEqual([
      { interruption_id: interruption_identity(capture, capture.turns[0]), expected_stage: null },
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
        { now: 102 },
      ),
    );
    expect(
      f.database.read((sql) => sql.all('SELECT * FROM deploy_interruption_deliveries')),
    ).toEqual([]);
    expect(f.database.read(select_recoveries).size).toBe(1);
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  }
});
test('recovery restores only the captured attempt and refused delivery errors that restored attempt', async () => {
  const f = setup();
  try {
    await f.start();
    const ticket = create(f.database);
    f.database.write((tx) => {
      tx.run("UPDATE tickets SET conversation_id='core' WHERE id=?", [ticket.id]);
      tx.run(
        "UPDATE ticket_step_attempts SET attempt_id=7,state='active' WHERE ticket_id=? AND state!='closed'",
        [ticket.id],
      );
      tx.run(
        "INSERT INTO conversation_lifecycle_facts VALUES ('core','turn','1',1,'turn','running',NULL)",
      );
    });
    const capture = manifest();
    const owned: CaptureManifest = {
      ...capture,
      turns: [
        {
          ...capture.turns[0],
          owner_kind: 'ticket',
          owner_id: ticket.id,
          attempt_id: 7,
          attempt_state: 'active',
        },
      ],
    };
    f.database.write((tx) => reconcile(tx, [owned], 100));
    expect(read(f.database, ticket.id).step_attempt).toMatchObject({
      attempt_id: 7,
      state: 'errored',
    });
    const references = f.database.read(select_recoveries).get('core')!;
    expect(references).toHaveLength(1);
    f.database.write((tx) => {
      expect(admit_recovery(tx, 'core', references, 101, 2)).toBeNull();
      expect(tx.get('SELECT restored_attempt_id FROM deploy_interruption_deliveries')).toEqual({
        restored_attempt_id: 8,
      });
    });
    expect(read(f.database, ticket.id).step_attempt).toMatchObject({
      attempt_id: 8,
      state: 'active',
    });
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
            status: 'refused',
            provider_identity: null,
          },
        ],
        { now: 102 },
      ),
    );
    expect(read(f.database, ticket.id).step_attempt).toMatchObject({
      attempt_id: 8,
      state: 'errored',
    });
    expect(
      f.database.read((sql) => sql.get('SELECT recovery_state FROM deploy_interruptions')),
    ).toEqual({ recovery_state: 'unable_to_resume' });
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  }
});
test('a recovery failure reports the still-current interrupted attempt once', async () => {
  const f = setup();
  try {
    await f.start();
    const ticket = create(f.database);
    f.database.write((tx) => {
      tx.run("UPDATE tickets SET conversation_id='core',manager_kind='chief' WHERE id=?", [
        ticket.id,
      ]);
      tx.run(
        "UPDATE ticket_step_attempts SET attempt_id=7,state='active' WHERE ticket_id=? AND state!='closed'",
        [ticket.id],
      );
      tx.run(
        "INSERT INTO conversation_lifecycle_facts VALUES ('core','turn','1',1,'turn','running',NULL)",
      );
    });
    const capture = manifest();
    f.database.write((tx) =>
      reconcile(
        tx,
        [
          {
            ...capture,
            turns: [
              {
                ...capture.turns[0],
                owner_kind: 'ticket',
                owner_id: ticket.id,
                attempt_id: 7,
                attempt_state: 'active',
              },
            ],
          },
        ],
        100,
      ),
    );
    const references = f.database.read(select_recoveries).get('core')!;
    f.database.write((tx) => {
      report_recovery_failure(tx, references, 'recovery failed before delivery', 101);
      report_recovery_failure(tx, references, 'recovery failed before delivery', 102);
    });
    const wakes = f.database.read((sql) =>
      sql.all<{ summary: string }>(
        "SELECT summary FROM manager_wakes WHERE ticket_id=? AND source_kind='worker_error'",
        [ticket.id],
      ),
    );
    expect(wakes).toHaveLength(1);
    expect(wakes[0].summary).toContain('Panels restart interrupted this Worker');
    expect(wakes[0].summary).toContain('Inspect its conversation before restarting it');
    expect(f.database.read(select_recoveries).size).toBe(0);
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  }
});
test.each(['refused', 'start error'] as const)(
  'recovery %s before binding notifies the supervisor',
  async (failure) => {
    const f = setup();
    try {
      await f.start();
      const ticket = create(f.database);
      f.database.write((tx) => {
        tx.run("UPDATE tickets SET conversation_id='core',manager_kind='chief' WHERE id=?", [
          ticket.id,
        ]);
        tx.run(
          "UPDATE ticket_step_attempts SET attempt_id=7,state='active' WHERE ticket_id=? AND state!='closed'",
          [ticket.id],
        );
        tx.run(
          "INSERT INTO conversation_lifecycle_facts VALUES ('core','turn','1',1,'turn','running',NULL)",
        );
      });
      const capture = manifest();
      f.database.write((tx) =>
        reconcile(
          tx,
          [
            {
              ...capture,
              turns: [
                {
                  ...capture.turns[0],
                  owner_kind: 'ticket',
                  owner_id: ticket.id,
                  attempt_id: 7,
                  attempt_state: 'active',
                },
              ],
            },
          ],
          100,
        ),
      );
      if (failure === 'refused')
        vi.spyOn(f.core, 'send').mockResolvedValue(
          new PromptDeliveryRefused({ refusal_reason: 'model_resolution_failed' }),
        );
      else vi.spyOn(f.core, 'is_running').mockRejectedValue(new Error('start error'));
      await recover_conversations(f.core, f.database);
      const wake = f.database.read((sql) =>
        sql.get<{ summary: string }>(
          "SELECT summary FROM manager_wakes WHERE ticket_id=? AND source_kind='worker_error'",
          [ticket.id],
        ),
      );
      expect(wake?.summary).toContain(
        failure === 'refused' ? 'recovery was refused' : 'recovery failed before delivery',
      );
      expect(f.database.read(select_recoveries).size).toBe(0);
    } finally {
      await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
    }
  },
);
test('a restart during recovery reports uncertainty without replay', async () => {
  const f = setup();
  try {
    await f.start();
    const ticket = create(f.database);
    f.database.write((tx) => {
      tx.run("UPDATE tickets SET conversation_id='core',manager_kind='chief' WHERE id=?", [
        ticket.id,
      ]);
      tx.run(
        "UPDATE ticket_step_attempts SET attempt_id=7,state='active' WHERE ticket_id=? AND state!='closed'",
        [ticket.id],
      );
      tx.run(
        "INSERT INTO conversation_lifecycle_facts VALUES ('core','turn','1',1,'turn','running',NULL)",
      );
    });
    const capture = manifest();
    f.database.write((tx) =>
      reconcile(
        tx,
        [
          {
            ...capture,
            turns: [
              {
                ...capture.turns[0],
                owner_kind: 'ticket',
                owner_id: ticket.id,
                attempt_id: 7,
                attempt_state: 'active',
              },
            ],
          },
        ],
        100,
      ),
    );
    const references = f.database.read(select_recoveries).get('core')!;
    f.database.write((tx) => {
      admit_recovery(tx, 'core', references, 101, 2);
      reconcile(tx, [], 102);
    });
    expect(f.database.read(select_recoveries).size).toBe(0);
    expect(read(f.database, ticket.id).step_attempt?.state).toBe('errored');
    const wake = f.database.read((sql) =>
      sql.get<{ summary: string }>(
        "SELECT summary FROM manager_wakes WHERE ticket_id=? AND source_kind='worker_error'",
        [ticket.id],
      ),
    );
    expect(wake?.summary).toContain('recovery delivery is uncertain');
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
    f.database.write((tx) => reconcile(tx, [manifest()], 100));
    f.database.write((tx) => bind_delivery(tx, 'core', 2));
    f.database.write((tx) => reconcile(tx, [], 101));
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

test.each(['started', 'changed attempt', 'refused', 'unknown', 'context_not_delivered'] as const)(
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
    const ticket = create(f.database);
    const capture = manifest({ deployment_id: 'mac-process:new' });
    f.database.write((tx) => {
      tx.run("UPDATE tickets SET conversation_id='core' WHERE id=?", [ticket.id]);
      tx.run(
        "UPDATE ticket_step_attempts SET attempt_id=7,state='active' WHERE ticket_id=? AND state!='closed'",
        [ticket.id],
      );
      tx.run(
        "INSERT INTO conversation_lifecycle_facts VALUES ('core','turn','1',1,'turn','running',NULL)",
      );
      tx.run("INSERT INTO conversation_background_tasks VALUES ('core','lost','Background job')");
      import_captured_turns(
        tx,
        {
          ...capture,
          turns: [
            {
              ...capture.turns[0],
              owner_kind: 'ticket',
              owner_id: ticket.id,
              attempt_id: 7,
              attempt_state: 'active',
            },
          ],
        },
        100,
        { attempt_error_reason: 'interrupted by a machine restart', ended_by: 'A machine restart' },
      );
    });
    expect(read(f.database, ticket.id).step_attempt?.state).toBe('errored');
    const core = new SqliteProcessConversationSystem(f.core.options);
    try {
      if (outcome === 'changed attempt') {
        const admit = f.store.admit_sender_messages.bind(f.store);
        vi.spyOn(f.store, 'admit_sender_messages').mockImplementationOnce((...args) => {
          f.database.write((tx) =>
            tx.run(
              "UPDATE ticket_step_attempts SET attempt_id=12,state='active' WHERE ticket_id=? AND state!='closed'",
              [ticket.id],
            ),
          );
          return admit(...args);
        });
      }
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
        f.database.read((sql) =>
          sql.get('SELECT status,restored_attempt_id FROM deploy_interruption_deliveries'),
        );
      const recovery_state = () =>
        f.database.read((sql) => sql.get('SELECT recovery_state FROM deploy_interruptions'));
      if (outcome === 'changed attempt') {
        await vi.waitFor(() =>
          expect(
            f.store.read_events_after('core', 0).some((event) => event.kind === 'prompt'),
          ).toBe(true),
        );
        expect(delivery()).toBeUndefined();
        expect(read(f.database, ticket.id).step_attempt).toMatchObject({
          attempt_id: 12,
          state: 'active',
        });
        expect(recovery_state()).toEqual({ recovery_state: 'awaiting_action' });
        const { delivered_text } = await (await f.child).inspect();
        expect(delivered_text).toEqual([expect.stringContaining('Background job')]);
        expect(delivered_text[0]).not.toContain('interruption context');
      } else {
        await vi.waitFor(() =>
          expect(delivery()).toEqual({
            status: outcome,
            restored_attempt_id: 8,
          }),
        );
        if (outcome === 'started') {
          expect(await core.is_running('core')).toBe(true);
          expect(ticketStatusLabel(read(f.database, ticket.id).ticket_status)).toBe('Agent owned');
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
          expect(read(f.database, ticket.id).step_attempt).toMatchObject({
            attempt_id: 8,
            state: 'errored',
          });
          expect(recovery_state()).toEqual({ recovery_state: 'unable_to_resume' });
          expect(f.database.read(select_recoveries).size).toBe(0);
        }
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
      reconcile(tx, [manifest()], 100);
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
    reconcile(tx, [manifest()], 100);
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
      reconcile(tx, [manifest()], 100);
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
      reconcile(tx, [manifest()], 100);
    });
    await recover_conversations(f.core, f.database, { startup: true });
    expect(f.children).toHaveLength(0);
    expect(f.database.read(select_recoveries).size).toBe(1);
    f.database.write((tx) => seed_machine_lease(tx, HOME_MACHINE_ID));
    await recover_conversations(f.core, f.database, { conversation_ids: ['core'] });
    await vi.waitFor(() => expect(f.children).toHaveLength(1));
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  }
});
