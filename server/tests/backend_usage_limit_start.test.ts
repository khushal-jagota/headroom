/** Distinct gap: nothing else proves a saved usage limit reaches Ticket creation. */
import { expect, test } from 'vitest';
import { BackendStateStore } from '../conversation/backend_state.ts';
import { usage_window } from '../conversation/backend_usage/logic/windows.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import { create, fixture } from './ticket_fixture.ts';

const reading = (backend: string, percent: number, resets_at: Date) => ({
  backend_key: parse_backend_instance_id(backend),
  outcome: 'succeeded' as const,
  detail: null,
  observed_at: new Date(),
  windows: [
    usage_window({
      id: 'five_hour',
      kind: 'five_hour',
      model_scope: null,
      used_percent: percent,
      resets_at,
    }),
  ],
});

test('a Ticket cannot start on a backend at a known limit until the limit resets', () => {
  const database = fixture();
  const state = new BackendStateStore(database);
  const hour = 3_600_000;
  const first = create(database, { title: 'No reading' });
  const { employee_backend: backend, machine_id } = first;
  state.keep_successful_usage(reading(backend, 100, new Date(Date.now() + hour)), machine_id);
  expect(() => create(database, { title: 'At limit' })).toThrow(
    /usage limit.*Choose another backend/,
  );
  state.keep_successful_usage(reading(backend, 100, new Date(Date.now() - hour)), machine_id);
  create(database, { title: 'After reset' });
});
