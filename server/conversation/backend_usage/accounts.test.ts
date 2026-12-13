/**
 * Distinct gap: the per-machine route tests prove that each machine keeps its own figures. They do
 * not prove that one account on two machines is one entry with its freshest figures, that an
 * account fails only when every machine failed, or that the one refresh reports each account
 * while it waits. This reuses the SQL fixture and machine lease; machines answer through stubs.
 */
import { expect, test } from 'vitest';
import { fixture } from '../../tests/ticket_fixture.ts';
import { seed_machine_lease } from '../../machines/testing/lease.ts';
import { BackendStateStore, save_machine_model_list } from '../backend_state.ts';
import { HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID } from '../../execution_identity.ts';
import { parse_backend_instance_id } from '../../drivers/core/identity.ts';
import { Deferred } from '../../core/deferred.ts';
import { usage_window } from './logic/windows.ts';
import { read_usage_accounts, usage_accounts_json } from './accounts.ts';
import type { BackendSnapshot } from '../snapshot/contracts.ts';

const claude = parse_backend_instance_id('claude');
const card = (account_label: string): BackendSnapshot => ({
  backend_key: claude,
  installed: true,
  executable_path: '/machine/claude',
  version: '1',
  identity: {
    status: 'authenticated',
    account_label,
    detail: 'max plan via claude.ai',
    login_command: null,
  },
  available_models: [],
  reasoning_effort_options: [],
  default_model_id: null,
  default_reasoning_effort: null,
  update_advisory: null,
  diagnoses: [],
  models_complete: true,
});
const figures = (used_percent: number, observed_at: string) => ({
  backend_key: claude,
  outcome: 'succeeded' as const,
  detail: null,
  observed_at: new Date(observed_at),
  windows: [
    usage_window({
      id: 'seven_day',
      kind: 'seven_day',
      model_scope: null,
      used_percent,
      resets_at: null,
    }),
  ],
});
const failed = {
  backend_key: claude,
  outcome: 'failed' as const,
  detail: 'No answer.',
  observed_at: null,
  windows: [],
};
const account = { account_label: 'Owner@Example.com', account_detail: 'max plan via claude.ai' };

test('machines share usage by account and keep failures with the account they checked', async () => {
  const database = fixture();
  const state = new BackendStateStore(database);
  const read = () => database.read((sql) => read_usage_accounts(sql, state.usage_refresh.view()));
  const first_figures = figures(40, '2026-12-01T10:00:00Z');
  state.keep_vps_model_list(card(account.account_label));
  state.keep_usage_result(first_figures, HOME_MACHINE_ID, account);
  state.keep_usage_result(failed, HOME_MACHINE_ID, account);

  // The only machine with figures switches accounts before it checks the new account's usage.
  const other = { ...account, account_label: 'other@example.com' };
  state.keep_vps_model_list(card(other.account_label));
  const by_label = (label: string) =>
    read().accounts.find((entry) => entry.account_label === label);
  expect(by_label(account.account_label)).toMatchObject({
    windows: [{ used_percent: 40 }],
    failure: { outcome: 'failed' },
  });
  expect(state.read_account_usage(claude, HOME_MACHINE_ID)).toMatchObject({
    account_label: other.account_label,
    windows: [],
    failure: null,
  });

  // The new account's first check fails after the machine has switched back.
  state.keep_vps_model_list(card(account.account_label));
  state.keep_usage_result(failed, HOME_MACHINE_ID, other);
  expect(state.read_account_usage(claude, HOME_MACHINE_ID)).toMatchObject({ failure: null });
  expect(by_label(other.account_label)?.failure?.outcome).toBe('failed');

  database.write((tx) => {
    seed_machine_lease(tx, ORIGINAL_MAC_MACHINE_ID);
    save_machine_model_list(tx, ORIGINAL_MAC_MACHINE_ID, card('owner@example.com'));
  });
  state.keep_usage_result(first_figures, HOME_MACHINE_ID, account);
  state.keep_usage_result(figures(55.5, '2026-12-01T11:00:00Z'), ORIGINAL_MAC_MACHINE_ID, account);
  const [merged] = read().accounts;
  expect(read().accounts).toHaveLength(1);
  expect(merged).toMatchObject({
    account_label: 'Owner@Example.com',
    plan: 'Max',
    checking: false,
    failure: null,
  });
  expect(merged!.observed_at).toEqual(new Date('2026-12-01T11:00:00Z'));
  expect(merged!.windows[0]!.used_percent).toBe(55.5);
  expect(usage_accounts_json(read(), ['claude']).accounts[0]!.windows[0]).toMatchObject({
    used_percent: 55.5,
    remaining_percent: 45,
  });
  // The popover's card on either machine shows the same entry.
  expect(state.read_account_usage(claude, HOME_MACHINE_ID)).toEqual(merged);

  // One machine failing keeps the account good. Both failing marks it with the newest failure.
  state.keep_failed_usage(failed, ORIGINAL_MAC_MACHINE_ID, new Date('2026-12-01T12:00:00Z'));
  expect(read().accounts[0]!.failure).toBeNull();
  state.keep_failed_usage(failed, HOME_MACHINE_ID, new Date('2026-12-01T12:05:00Z'));
  expect(read().accounts[0]!.failure).toMatchObject({
    outcome: 'failed',
    failed_at: new Date('2026-12-01T12:05:00Z'),
  });
  expect(read().accounts[0]!.windows[0]!.used_percent).toBe(55.5);

  // The run reports the account as checking until its last machine answers. A second caller joins.
  const answers = new Map(
    [HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID].map((id) => [id, new Deferred<void>()]),
  );
  const asked: string[] = [];
  const pairs = [...answers.keys()].map((machine_id) => ({ machine_id, backend_key: claude }));
  let announced = 0;
  const refresh = (pair: { machine_id: string }) => {
    asked.push(pair.machine_id);
    return answers.get(pair.machine_id)!.promise;
  };
  const first = state.usage_refresh.start(pairs, refresh, () => announced++);
  const joined = state.usage_refresh.start(pairs, refresh, () => announced++);
  expect(joined).toBe(first);
  expect(read().refresh).toEqual({ running: true, accounts_checking: 1, accounts_in_run: 1 });
  state.keep_usage_result(figures(60, '2026-12-01T13:00:00Z'), HOME_MACHINE_ID, account);
  answers.get(HOME_MACHINE_ID)!.resolve();
  await Promise.resolve();
  await Promise.resolve();
  expect(read().accounts[0]).toMatchObject({ checking: true, failure: null });
  answers.get(ORIGINAL_MAC_MACHINE_ID)!.resolve();
  await first;
  expect(asked).toEqual([HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID]);
  expect(read().refresh).toEqual({ running: false, accounts_checking: 0, accounts_in_run: 0 });
  expect(read().accounts[0]).toMatchObject({ checking: false, failure: null });
  expect(read().accounts[0]!.windows[0]!.used_percent).toBe(60);
  // Start, each answer, and the end each tell open screens to read again.
  expect(announced).toBe(4);
});
