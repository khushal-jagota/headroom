/**
 * Risk: the card is the one source of update words for web, iPhone and the desktop page. A
 * wrong rule hides an action, claims a finished update, or misses a device that must update.
 */
import { expect, test } from 'vitest';
import { installed_update_labels } from '../../release/testing/installed_update_labels.ts';
import { update_card } from './card.ts';
import type { MachineUpdateState, UpdateCardFacts } from '../view_contracts.d.ts';

const attempt = {
  attempt_id: 'a1',
  from_sha: '1'.repeat(40),
  to_sha: '2'.repeat(40),
  state: 'done' as const,
  detail: null,
  deadline_at: null,
  interruption: null,
};
const facts: UpdateCardFacts = {
  state: 'available',
  allowed_actions: ['update'],
  available: { app_sha: '2'.repeat(40) },
  attempt: null,
  app_sha: '1'.repeat(40),
  detail: null,
  interruption: { stops_agents: false, agents: [], machine_ids: [] },
  machines: [],
  available_machines: [],
  client_versions: [],
};
const at = (state: UpdateCardFacts['state'], extra: Partial<UpdateCardFacts> = {}) =>
  update_card({ ...facts, state, ...extra });
const machine = (name: string, state: MachineUpdateState['state']): MachineUpdateState => ({
  machine_id: name,
  name,
  platform: 'linux',
  present: state !== 'waiting',
  build_id: 'old',
  target_build_id: 'new',
  changed: true,
  state,
  attempt_id: 'old',
  request_id: name,
  detail: null,
  can_retry: state === 'failed',
});

test('each server state has its words, and only an allowed press', () => {
  const failed = {
    attempt: { ...attempt, state: 'failed' as const },
    allowed_actions: ['retry'] as const,
  };
  const installed = { attempt, app_sha: attempt.to_sha };
  const cards = {
    available: at('available'),
    updating: at('updating'),
    failed: at('failed', { ...failed, detail: 'The previous release is running.' }),
    up_to_date: at('up_to_date'),
    installed: at('not_checked', installed),
    not_checked: at('not_checked'),
    unchecked: at('check_unavailable', { detail: 'GitHub did not answer.' }),
    unchecked_installed: at('check_unavailable', installed),
  };
  expect(
    Object.fromEntries(
      Object.entries(cards).map(([name, card]) => [
        name,
        [card.title, card.tone, card.action?.does ?? null, card.detail, card.track],
      ]),
    ),
  ).toEqual({
    available: ['Update available', 'settled', 'install', null, false],
    updating: ['Updating…', 'changing', null, null, true],
    failed: ["Update didn't install", 'wrong', 'retry', 'The previous release is running.', false],
    up_to_date: ['Up to date', 'done', null, null, false],
    installed: ['Update installed', 'done', null, null, false],
    not_checked: ['Not checked for updates', 'done', null, null, false],
    unchecked: ['Couldn’t check for updates', 'wrong', null, 'GitHub did not answer.', false],
    unchecked_installed: ['Couldn’t check for updates', 'wrong', null, null, false],
  });
  expect(at('available', { allowed_actions: [] }).action).toBeNull();
  expect(at('failed', { ...failed, allowed_actions: [] }).action).toBeNull();
});

test('machine rows decide the settled title and carry their own words', () => {
  for (const [state, title] of [
    ['failed', 'Machine update needs attention'],
    ['unavailable', 'Machine update needs attention'],
    ['updating', 'Updating machines…'],
    ['waiting', 'Machine updates'],
  ] as const)
    expect(at('up_to_date', { machines: [machine('Desk', state)] }).title).toBe(title);
  const rows = [
    machine('desk', 'failed'),
    machine('server', 'updating'),
    machine('away', 'waiting'),
    { ...machine('done', 'current') },
    { ...machine('fresh', 'current'), attempt_id: null },
    machine('unsupported', 'unavailable'),
  ];
  expect(at('up_to_date', { machines: rows }).machines.map((row) => row.label)).toEqual([
    'Update failed',
    'Updating…',
    'Updates when it is back',
    'Done',
    'Up to date',
    'Needs an update to continue',
  ]);
});

test('an offer describes each finished machine by the offer, and keeps an unfinished target', () => {
  const rows = [machine('desk', 'failed'), machine('done', 'current')];
  const offered = rows.map((row) => ({
    ...row,
    attempt_id: null,
    state: 'available' as const,
    can_retry: false,
  }));
  offered[1] = { ...offered[1]!, present: false };
  const card = at('available', { machines: rows, available_machines: offered });
  expect(card.machines.map((row) => [row.machine_id, row.state, row.label])).toEqual([
    ['desk', 'failed', 'Update failed'],
    ['done', 'available', 'Updates when it is back'],
  ]);
  expect(at('up_to_date', { machines: rows, available_machines: offered }).machines[1]?.state).toBe(
    'current',
  );
});

test('the impact names stopped agents for an offer, a running update, and a retry', () => {
  const interruption = { stops_agents: true, agents: ['Release proof'], machine_ids: ['desk'] };
  const stops = { sentence: 'This update stops your agents', agents: ['Release proof'] };
  expect(at('available', { interruption }).impact).toEqual(stops);
  expect(at('available').impact).toEqual({ sentence: 'Your agents keep running', agents: [] });
  const running = { ...attempt, state: 'failed' as const, interruption };
  expect(at('updating', { attempt: running }).impact).toEqual(stops);
  expect(at('failed', { attempt: running, allowed_actions: ['retry'] }).impact).toEqual(stops);
  expect(at('failed', { attempt: running, allowed_actions: [] }).impact).toBeNull();
  expect(at('up_to_date', { attempt: running, interruption }).impact).toBeNull();
});

test('only an offer warns about the devices its limits leave behind', () => {
  const compatibility = {
    ios: { minimum_build: 20 },
    desktop_shell: { minimum_bridge_version: 3 },
    machine: { minimum_protocol_version: 4, maximum_protocol_version: 6 },
    outbox_format: 2,
  };
  const offer = {
    available: { app_sha: '2'.repeat(40), compatibility },
    machines: [machine('Office', 'available')],
  };
  const office = { kind: 'machine' as const, device_id: 'Office', version: '1' };
  expect(
    at('available', {
      ...offer,
      client_versions: [
        { kind: 'ios', device_id: 'phone', version: '1', build: 19 },
        { kind: 'desktop', device_id: 'desk', version: '1', bridge_version: 2 },
        { ...office, protocol_version: 7, outbox_format: 2 },
      ],
    }).warnings,
  ).toEqual([
    'Update the iPhone app in TestFlight first.',
    'Your desktop app needs an update first.',
    'Office needs an update to continue.',
  ]);
  for (const client of [
    { ...office, protocol_version: 3, outbox_format: 2 },
    { ...office, protocol_version: 6, outbox_format: 1 },
  ])
    expect(at('available', { ...offer, client_versions: [client] }).warnings).toEqual([
      'Office needs an update to continue.',
    ]);
  const compatible = [{ kind: 'ios' as const, device_id: 'phone', version: '1', build: 20 }];
  expect(at('available', { ...offer, client_versions: compatible }).warnings).toEqual([]);
  const old_phone = [{ kind: 'ios' as const, device_id: 'phone', version: '1', build: 19 }];
  expect(at('available', { client_versions: old_phone }).warnings).toEqual([]);
  expect(at('updating', { ...offer, client_versions: old_phone }).warnings).toEqual([]);
});

test('keeps old card fields readable and only promises restoration after the previous version is available', () => {
  const failed = { ...attempt, state: 'failed' as const, detail: 'Health check failed' };
  const running = { attempt: failed, app_sha: failed.from_sha, writes_admitted: true };
  const restored = at('failed', running);
  expect(restored.experience?.failure).toEqual({
    detail: 'Health check failed',
    previous_version_available: true,
  });
  expect(restored).toMatchObject({ title: "Update didn't install", machines: [], warnings: [] });
  const current = restored.experience!.copy.failed;
  const previous = {
    ...current,
    title: "The update didn't install",
    restored: 'Panels is back on the version you had.',
    not_restored: undefined,
  };
  expect(installed_update_labels(previous)).toEqual({
    install: 'Update',
    dialog: "The update didn't install",
    heading: "The update didn't install",
  });
  expect(installed_update_labels(current)).toEqual({
    install: 'Update Panels',
    dialog: 'Not updated.',
    heading: 'Not updated. Panels is back as it was.',
  });
  expect(() => installed_update_labels({ ...previous, title: current.title })).toThrow();
  for (const facts of [
    { ...running, app_sha: failed.to_sha },
    { ...running, writes_admitted: false },
    { ...running, attempt: { ...failed, rollback_failed: true } },
  ]) {
    expect(at('failed', facts).experience?.failure?.previous_version_available).toBe(false);
  }
  expect(
    at('updating', { attempt: { ...failed, state: 'installing' } }).experience?.failure,
  ).toBeNull();
});
