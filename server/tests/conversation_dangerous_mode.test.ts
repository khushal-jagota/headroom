/** Dangerous mode answers permission asks at the conversation core, for every backend. */
import { expect, test, vi } from 'vitest';
import { setup } from './conversation_core_fixture.ts';
import { BackendPermissionAsk, PermissionAskRaised } from '../conversation/backends/contracts.ts';
import {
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
async function conversation(dangerous_mode: { on: boolean }) {
  const f = setup({ core: { dangerous_mode: () => dangerous_mode.on } });
  await f.start();
  await f.send();
  const child = await f.child;
  const raise = async (ask: BackendPermissionAsk) => {
    await child.emit(new PermissionAskRaised({ ask }));
    await child.flush_events();
  };
  const rows = <T extends ConversationEventPayload>(type: new (...args: never[]) => T): T[] =>
    f.store
      .read_events_after('core', 0)
      .map((row) => row.payload)
      .filter((payload): payload is T => payload instanceof type);
  const pending_ask = () =>
    f.database.read((sql) => conversation_attention(sql, 'core').get('core')!.pending_ask);
  return { f, child, raise, rows, pending_ask };
}

test('with Dangerous mode on an ask is allowed at once and raises no alert; off, the next waits', async () => {
  const dangerous_mode = { on: true };
  const { f, child, raise, rows, pending_ask } = await conversation(dangerous_mode);
  await child.configure('answer_permission_ask', { barrier: 'answer' });
  await raise(
    new BackendPermissionAsk({
      ask_id: 'first',
      title: 'Edit',
      detail: null,
      options: [allow, deny],
    }),
  );
  // The automatic answer is on its way. The ask is recorded with its choice and waits for no one.
  await child.wait_for_barrier('answer');
  expect(rows(PermissionAskedEventPayload).map((ask) => ask.dangerous_mode_option_id)).toEqual([
    'allow',
  ]);
  expect(pending_ask()).toBe(false);
  await child.release('answer');
  await vi.waitFor(() =>
    expect(rows(PermissionAnsweredEventPayload)).toMatchObject([
      { option_id: 'allow', fate: 'applied', answered_by_dangerous_mode: true },
    ]),
  );
  const [asked] = rows(PermissionAskedEventPayload);
  const [answered] = rows(PermissionAnsweredEventPayload);
  expect(row_body(asked!, { created_at: 0, settlement: answered! })).toMatchObject({
    state: 'answered',
    answered_option_label: 'Allow once',
    answered_by_dangerous_mode: true,
  });

  // Switched off: the very next ask waits for a person, as before.
  dangerous_mode.on = false;
  await child.configure('answer_permission_ask', {});
  await raise(
    new BackendPermissionAsk({
      ask_id: 'second',
      title: 'Run',
      detail: null,
      options: [allow, deny],
    }),
  );
  await f.core.wait_until_quiescent();
  expect(f.core.runtime_turn('core')!.pending_permission_ask_ids.size).toBe(1);
  expect(rows(PermissionAskedEventPayload).at(-1)!.dangerous_mode_option_id).toBeNull();
  expect(rows(PermissionAnsweredEventPayload)).toHaveLength(1);
  expect(pending_ask()).toBe(true);
  await f.core.shutdown({ deadline: performance.now() / 1000 + 5 });
});

// Distinct gap: an ACP agent that does not say what it will touch gets deny-only choices. The
// child now accepts its withheld allow choice, so the core alone keeps it from people.
test('a withheld allow choice is refused to people, and switching Dangerous mode on uses it', async () => {
  const dangerous_mode = { on: false };
  const { f, child, raise, rows } = await conversation(dangerous_mode);
  await raise(
    new BackendPermissionAsk({
      ask_id: 'untargeted',
      title: 'Tool',
      detail: 'The agent did not specify a target.',
      options: [deny],
      withheld_options: [allow],
    }),
  );
  await f.core.wait_until_quiescent();
  const [ask] = f.core.runtime_turn('core')!.pending_permission_ask_ids;
  expect(await f.core.answer_permission_ask('core', ask!, 'allow')).toBe('refused');
  expect(rows(PermissionAnsweredEventPayload)).toEqual([]);

  dangerous_mode.on = true;
  await f.core.answer_waiting_permission_asks_by_dangerous_mode();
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
