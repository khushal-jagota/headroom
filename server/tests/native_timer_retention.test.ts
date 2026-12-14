// Native timers live in the agent's own process, so the idle stop decides whether they can fire.
import { expect, test } from 'vitest';
import { setup } from './conversation_core_fixture.ts';
import {
  BackendStreamEnded,
  NativeTimersReported,
  TurnEnded,
} from '../conversation/backends/contracts.ts';
import { ConversationRoleMaterials, ConversationStartRequest } from '../conversation/contracts.ts';
import { text_message_content } from '../conversation/message_content.ts';

function slots(f: ReturnType<typeof setup>): string[] {
  return f.database.read((sql) =>
    sql
      .all<{
        conversation_id: string;
      }>('SELECT conversation_id FROM conversation_native_timer_slots ORDER BY conversation_id')
      .map((row) => row.conversation_id),
  );
}

async function idle_conversation(f: ReturnType<typeof setup>, conversation_id: string) {
  if (conversation_id === 'core') {
    await f.start();
    await f.send();
  } else {
    await f.core.start_conversation(
      new ConversationStartRequest({
        conversation_id,
        model: 'model',
        workspace_folder: '/workspace',
        role_materials: new ConversationRoleMaterials({
          role_text: 'Role',
          identity_environment_variables: [],
        }),
      }),
    );
    await f.core.send(conversation_id, text_message_content('one'), {
      sender_label: 'Owner',
      sender_message_id: `${conversation_id}-sender`,
    });
  }
  const state = f.core.conversations.get(conversation_id)!;
  await expect.poll(() => state.running_turn).not.toBeNull();
  await f.core.take_local_backend_event(
    state,
    state.running_turn!.token,
    new TurnEnded({ ending: 'completed' }),
  );
  return state;
}

/** A fifth timer on the same machine must survive the idle sweep like the first. */
async function retention_and_ticket_rule(): Promise<void> {
  let refusal: string | null = null;
  const f = setup({
    core: { idle_child_stop_after_seconds: 0 },
    record: { may_start_turn: () => refusal },
  });
  try {
    const ids = ['core', 'second', 'third', 'fourth', 'fifth'];
    const hosts = [];
    for (const id of ids) {
      const state = await idle_conversation(f, id);
      hosts.push(state);
      await f.core.take_local_backend_event(
        state,
        null,
        new NativeTimersReported({ timers_can_fire: true }),
      );
    }
    const core = hosts[0];
    // The backend can report the same timer again.
    await f.core.take_local_backend_event(
      core,
      null,
      new NativeTimersReported({ timers_can_fire: true }),
    );
    // Let any queued notices reach the agent before we check its prompts.
    await Promise.all(hosts.flatMap((state) => [...state.settlement_tasks]));
    await f.core.sweep_idle_children();
    for (const state of hosts) {
      expect(state.child).not.toBeNull();
      const events = f.store.read_events_after(state.record.conversation_id, 0);
      expect(events.filter((row) => row.kind === 'prompt')).toHaveLength(1);
    }

    // The usual idle stop applies as soon as the last timer ends.
    const fifth = hosts[4];
    await f.core.take_local_backend_event(
      fifth,
      null,
      new NativeTimersReported({ timers_can_fire: false }),
    );
    await f.core.sweep_idle_children();
    expect(fifth.child).toBeNull();

    // A timer turn needs the Ticket rule's permission. Without it the slot goes too.
    refusal = 'ticket_is_done';
    // Through the sink that a home-hosted driver uses.
    expect(
      await core.child_event_sink!.start_agent_turn!('timer', undefined, { native_timer: true }),
    ).toBeNull();
    expect(core.running_turn).toBeNull();
    await f.core.sweep_idle_children();
    expect(slots(f)).toEqual([]);
    expect(core.child).toBeNull();
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
}

/** A timer run refused only because another turn runs tells its agent. */
async function refusal_by_another_turn(): Promise<void> {
  const f = setup();
  try {
    await f.start();
    await f.send();
    const core = f.core.conversations.get('core')!;
    await expect.poll(() => core.running_turn).not.toBeNull();
    expect(
      await core.child_event_sink!.start_agent_turn!('timer', undefined, { native_timer: true }),
    ).toBeNull();
    await f.core.take_local_backend_event(
      core,
      core.running_turn!.token,
      new TurnEnded({ ending: 'completed' }),
    );
    await expect
      .poll(() =>
        f.store
          .read_events_after('core', 0)
          .some(
            (row) =>
              row.kind === 'prompt' &&
              JSON.stringify(row.payload).includes('while Panels was starting another turn'),
          ),
      )
      .toBe(true);
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
}

/** A slot is freed when the wire ends or no child holds it. */
async function release_facts(): Promise<void> {
  const f = setup();
  try {
    const core = await idle_conversation(f, 'core');
    await f.core.take_local_backend_event(
      core,
      null,
      new NativeTimersReported({ timers_can_fire: true }),
    );
    expect(slots(f)).toEqual(['core']);
    await f.core.take_local_backend_event(core, null, new BackendStreamEnded());
    expect(slots(f)).toEqual([]);

    // A slot left by a previous process, with no child here, is freed by the next sweep.
    await f.core.kill('core');
    f.database.write((tx) =>
      tx.run(
        "INSERT INTO conversation_native_timer_slots SELECT conversation_id,machine_id,0 FROM conversations WHERE conversation_id='core'",
      ),
    );
    await f.core.sweep_idle_children();
    expect(slots(f)).toEqual([]);
  } finally {
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
  }
}

// Three phases share one case, so the suite's case count stays low. Each phase has its own fixture.
test('native timers keep all eligible children alive until the timers end or the Ticket rule refuses', async () => {
  await retention_and_ticket_rule();
  await refusal_by_another_turn();
  await release_facts();
});
