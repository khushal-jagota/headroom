/** Dangerous mode answers permission asks at the conversation core, for every backend. */
import { expect, test, vi } from 'vitest';
import { setup } from './conversation_core_fixture.ts';
import { BackendPermissionAsk, PermissionAskRaised } from '../conversation/backends/contracts.ts';
import { scripted_instance_controls } from '../drivers/testing/registry.ts';
import {
  DangerousModeReleasedEventPayload,
  PermissionAnsweredEventPayload,
  PermissionAskedEventPayload,
  PermissionAskOption,
} from '../conversation/events.ts';
import type { ConversationEventPayload } from '../conversation/events.ts';
import { row_body } from '../conversation/views/logic/bodies.ts';
import { conversation_attention } from '../notifications/attention.ts';

const allow = new PermissionAskOption({
  option_id: 'allow',
  label: 'Allow once',
  option_kind: 'allow_once',
});
const deny = new PermissionAskOption({
  option_id: 'deny',
  label: 'Deny once',
  option_kind: 'reject_once',
});

// Distinct gap: no test answered an ask without a person. Reuse the scripted-child core fixture,
// whose asks and answers cross the same core path as every backend's, local or remote.
// `next` holds the switch's next reads, so a test can turn it off between two of them.
async function conversation(dangerous_mode: { on: boolean; next?: boolean[] }) {
  const f = setup({
    core: { dangerous_mode: () => dangerous_mode.next?.shift() ?? dangerous_mode.on },
  });
  await f.start();
  await f.send();
  const child = await f.child;
  const raise = async (ask_id: string, options: Partial<BackendPermissionAsk> = {}) => {
    await child.emit(
      new PermissionAskRaised({
        ask: new BackendPermissionAsk({
          ask_id,
          title: ask_id,
          detail: null,
          options: [allow, deny],
          ...options,
        }),
      }),
    );
    await child.flush_events();
  };
  const rows = <T extends ConversationEventPayload>(type: new (...args: never[]) => T): T[] =>
    f.store
      .read_events_after('core', 0)
      .map((row) => row.payload)
      .filter((payload): payload is T => payload instanceof type);
  const pending_ask = () =>
    f.database.read((sql) => conversation_attention(sql, 'core').get('core')!.pending_ask);
  const waiting = () => [...f.core.runtime_turn('core')!.pending_permission_ask_ids];
  const answer_calls = async () =>
    (await child.inspect()).calls
      .filter((call) => call.command === 'answer_permission_ask')
      .map((call) => call.arguments?.option_id);
  return { f, child, raise, rows, pending_ask, waiting, answer_calls };
}

test('Dangerous mode allows an ask at once; a failed or switched-off answer and the next ask wait; agents restart', async () => {
  const dangerous_mode: { on: boolean; next?: boolean[] } = { on: true };
  const { f, child, raise, rows, pending_ask, waiting, answer_calls } =
    await conversation(dangerous_mode);
  await child.configure('answer_permission_ask', { barrier: 'answer' });
  await raise('first');
  // The automatic answer is on its way. The ask is recorded with its choice and waits for no one.
  await child.wait_for_barrier('answer');
  expect(rows(PermissionAskedEventPayload).map((ask) => ask.dangerous_mode_option_id)).toEqual([
    'allow',
  ]);
  expect(pending_ask()).toBe(false);
  // The switch goes off while that answer is already with the agent. Settling waits for it,
  // but only up to its bound: a hung agent must not hold the switch's route. The answer that
  // missed the bound counts as sent, so it is not given back, and it lands when the agent replies.
  dangerous_mode.on = false;
  let settled = false;
  const settling = f.core.settle_permission_asks_for_dangerous_mode(0.3).then(() => {
    settled = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(settled).toBe(false);
  await settling;
  expect(rows(DangerousModeReleasedEventPayload)).toEqual([]);
  expect(rows(PermissionAnsweredEventPayload)).toEqual([]);
  await child.release('answer');
  await vi.waitFor(() =>
    expect(rows(PermissionAnsweredEventPayload)).toMatchObject([
      { option_id: 'allow', fate: 'applied', answered_by_dangerous_mode: true },
    ]),
  );
  dangerous_mode.on = true;
  const [asked] = rows(PermissionAskedEventPayload);
  const [answered] = rows(PermissionAnsweredEventPayload);
  expect(row_body(asked!, { created_at: 0, settlement: answered! })).toMatchObject({
    state: 'answered',
    answered_option_label: 'Allow once',
    answered_by_dangerous_mode: true,
  });

  // The agent refuses the automatic answer. The ask goes back to people, with its alert.
  await child.configure('answer_permission_ask', {
    error: { name: 'PermissionAnswerWriteFailed', message: 'The agent refused the answer.' },
  });
  await raise('failed');
  await vi.waitFor(() => expect(rows(DangerousModeReleasedEventPayload)).toHaveLength(1));
  expect(waiting()).toHaveLength(1);
  expect(pending_ask()).toBe(true);
  await child.configure('answer_permission_ask', {});
  expect(await f.core.answer_permission_ask('core', waiting()[0]!, 'deny')).toBe('applied');
  expect(pending_ask()).toBe(false);

  // The switch goes off after the ask was claimed and before it was answered. Nothing answers
  // it, because the answer reads the switch again, and it goes back to people.
  dangerous_mode.on = false;
  dangerous_mode.next = [true];
  await raise('claimed');
  expect(rows(PermissionAskedEventPayload).at(-1)!.dangerous_mode_option_id).toBe('allow');
  await vi.waitFor(() => expect(rows(DangerousModeReleasedEventPayload)).toHaveLength(2));
  expect(waiting()).toHaveLength(1);
  expect(pending_ask()).toBe(true);
  expect(await answer_calls()).toEqual(['allow', 'allow', 'deny']);

  // Switched off: the very next ask is not claimed and waits for a person, as before.
  await raise('second');
  await f.core.wait_until_quiescent();
  expect(rows(PermissionAskedEventPayload).at(-1)!.dangerous_mode_option_id).toBeNull();
  expect(waiting()).toHaveLength(2);
  expect(rows(PermissionAnsweredEventPayload)).toHaveLength(2);
  expect(await answer_calls()).toEqual(['allow', 'allow', 'deny']);

  // A backend that fixes Dangerous mode at its start, as Letta Code and MastraCode do, gets a
  // fresh child before the next message after the switch changed. The running turn ends first.
  scripted_instance_controls(
    f.core.options.backend_registry,
    f.core.conversations.get('core')!.record.backend_key,
  ).capabilities.sessions.fixesDangerousModeAtStart = true;
  const started = async (index: number) =>
    (await f.children[index]!.inspect()).calls.find((call) => call.command === 'start')
      ?.arguments as { resolved_start: { dangerous_mode: boolean } };
  expect((await started(0)).resolved_start.dangerous_mode).toBe(true);
  await child.finish();
  await f.core.wait_until_quiescent();
  await f.send('two', 'two');
  await vi.waitFor(() => expect(f.children).toHaveLength(2));
  expect((await started(1)).resolved_start.dangerous_mode).toBe(false);
  await vi.waitFor(async () =>
    expect((await f.children[1]!.inspect()).delivered_text.join('')).toContain('two'),
  );
  await f.core.shutdown({ deadline: performance.now() / 1000 + 5 });
});

// Distinct gap: an ACP agent that does not say what it will touch gets deny-only choices. The
// child now accepts its withheld allow choice, so the core alone keeps it from people.
test('a withheld allow choice is refused to people, and switching Dangerous mode on uses it', async () => {
  const dangerous_mode = { on: false };
  const { f, child, raise, rows } = await conversation(dangerous_mode);
  await raise('untargeted', {
    detail: 'The agent did not specify a target.',
    options: [deny],
    withheld_options: [allow],
  });
  await f.core.wait_until_quiescent();
  const [ask] = f.core.runtime_turn('core')!.pending_permission_ask_ids;
  expect(await f.core.answer_permission_ask('core', ask!, 'allow')).toBe('refused');
  expect(rows(PermissionAnsweredEventPayload)).toEqual([]);

  dangerous_mode.on = true;
  await f.core.settle_permission_asks_for_dangerous_mode();
  expect(rows(PermissionAnsweredEventPayload)).toMatchObject([
    { ask_id: ask, option_id: 'allow', fate: 'applied', answered_by_dangerous_mode: true },
  ]);
  expect(
    (await child.inspect()).calls
      .filter((call) => call.command === 'answer_permission_ask')
      .map((call) => call.arguments?.option_id),
  ).toEqual(['allow']);
  await f.core.shutdown({ deadline: performance.now() / 1000 + 5 });
});
