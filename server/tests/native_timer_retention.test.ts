// Native timers live in the agent's own process, so the idle stop decides whether they can fire.
// These cases prove the retention rule at the core: one shared slot count per machine, the
// release facts, the Ticket rule, and the notice for a timer that has no slot.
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

/** One shared slot count, its notice, and the Ticket rule decide which timer hosts stay. */
async function cap_notice_and_ticket_rule(): Promise<void> {
  let refusal: string | null = null;
  const f = setup({
    core: {
      idle_child_stop_after_seconds: 0,
      native_timer_slots_per_machine: 1,
    },
    record: { may_start_turn: () => refusal },
  });
  try {
    const core = await idle_conversation(f, 'core');
    const other = await idle_conversation(f, 'other');
    const timers = (timers_can_fire: boolean) => new NativeTimersReported({ timers_can_fire });

    // Two timers in one child share one slot. The second child finds the machine full.
    await f.core.take_local_backend_event(core, null, timers(true));
    await f.core.take_local_backend_event(core, null, timers(true));
    await f.core.take_local_backend_event(other, null, timers(true));
    expect(slots(f)).toEqual(['core']);
    // Its agent hears it once, even when the backend reports the timer again.
    await f.core.take_local_backend_event(other, null, timers(true));
    await expect
      .poll(
        () =>
          f.store
            .read_events_after('other', 0)
            .filter(
              (row) => row.kind === 'prompt' && JSON.stringify(row.payload).includes('timer slot'),
            ).length,
      )
      .toBe(1);
    await expect.poll(() => other.running_turn).not.toBeNull();
    await f.core.take_local_backend_event(
      other,
      other.running_turn!.token,
      new TurnEnded({ ending: 'completed' }),
    );

    // The sweep keeps the slot holder and stops the child without a slot.
    await f.core.sweep_idle_children();
    expect(core.child).not.toBeNull();
    expect(other.child).toBeNull();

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

/** A slot is freed when no timer is left, the wire ends, or no child holds it. */
async function release_facts(): Promise<void> {
  const f = setup({ core: { native_timer_slots_per_machine: 1 } });
  try {
    const core = await idle_conversation(f, 'core');
    await f.core.take_local_backend_event(
      core,
      null,
      new NativeTimersReported({ timers_can_fire: true }),
    );
    await f.core.take_local_backend_event(
      core,
      null,
      new NativeTimersReported({ timers_can_fire: false }),
    );
    expect(slots(f)).toEqual([]);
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
test('timer slots keep only timer hosts, within the cap and the Ticket rule', async () => {
  await cap_notice_and_ticket_rule();
  await refusal_by_another_turn();
  await release_facts();
});
