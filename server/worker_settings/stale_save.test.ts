import { expect, test } from 'vitest';
import { createApp } from '../app.ts';
import { loadConfig } from '../core/config.ts';
import { fixture, fixture_path } from '../tests/ticket_fixture.ts';
import { routes } from './routes.ts';
// Two Settings pages read the same Worker type, and each saves an edit to a different
// stage. Only the HTTP save shows that the second, out-of-date save cannot undo the first.
test('a Worker type save edited from an older read is refused and keeps the newer save', async () => {
  const database = fixture();
  const config = loadConfig(undefined, {
    PLAN_DB_PATH: fixture_path(database),
    PLAN_TEST_MODE: '1',
  });
  const app = await createApp(config, { database, areas: [{ prefix: '/api', routes }] });
  try {
    const url = '/api/worker-types/research';
    const opened = (await app.inject({ url })).json();
    const edit = (index: number, instructions: string) => ({
      ...opened,
      stages: opened.stages.map((stage: { instructions: string }, at: number) =>
        at === index ? { ...stage, instructions } : stage,
      ),
      edited_from: opened,
    });
    const first = await app.inject({
      method: 'POST',
      url: '/api/worker-types',
      payload: edit(0, 'First tab edit'),
    });
    expect(first.statusCode).toBe(200);
    const second = await app.inject({
      method: 'POST',
      url: '/api/worker-types',
      payload: edit(1, 'Second tab edit'),
    });
    expect(second.statusCode).toBe(409);
    expect(second.json()).toMatchObject({ error: { code: 'revision_conflict' } });
    const stored = (await app.inject({ url })).json();
    expect(stored.stages[0].instructions).toBe('First tab edit');
    expect(stored.stages[1].instructions).toBe(opened.stages[1].instructions);
  } finally {
    await app.close();
  }
});
