import { expect, test } from 'vitest';
import { createApp } from '../app.ts';
import { loadConfig } from '../core/config.ts';
import { create, fixture, fixture_path, read } from '../tests/ticket_fixture.ts';
import { routes } from './routes.ts';
import { ChiefResources } from './resource_versions.ts';
import type { FastifyRequest } from 'fastify';
// The picker and full saves use different HTTP payloads but write the same preset.
// The phone reads the Worker list and skills as versioned resources: after the saves, each
// version provider must still build the body that its route serves.
test('preset saves keep independent model and workflow edits and reject competing or unversioned writes', async () => {
  const database = fixture();
  const config = loadConfig(undefined, {
    PLAN_DB_PATH: fixture_path(database),
    PLAN_TEST_MODE: '1',
  });
  const app = await createApp(config, { database, areas: [{ prefix: '/api', routes }] });
  try {
    const ticket = create(database, { worker_type: 'research' });
    const url = '/api/worker-types/research';
    const opened = (await app.inject({ url })).json();
    const settings = async () =>
      (await app.inject({ url: '/api/workers/research' })).json().settings;
    const defaults = (await settings()).launch_defaults;
    const next = { ...defaults, employee_launch_model: 'new-model' };
    const pick = (payload: object) =>
      app.inject({ method: 'PUT', url: '/api/workers/research/launch-defaults', payload });
    const save = (payload: object) =>
      app.inject({ method: 'POST', url: '/api/worker-types', payload });
    const edit = (index: number, instructions: string) => ({
      ...opened,
      stages: opened.stages.map((stage: { instructions: string }, at: number) =>
        at === index ? { ...stage, instructions } : stage,
      ),
    });

    expect((await pick({ ...next, edited_from: defaults })).statusCode).toBe(200);
    const first = await save({ ...edit(0, 'First tab edit'), edited_from: opened });
    expect(first.json()).toEqual({
      ...edit(0, 'First tab edit'),
      profile: { ...opened.profile, default_model: next.employee_launch_model },
    });
    const guidance = (await settings()).specialist_skill.markdown_body;
    expect(guidance).toContain('First tab edit');

    const second = edit(1, 'Second tab edit');
    expect((await save(second)).statusCode).toBe(409);
    expect((await save({ ...second, edited_from: opened })).json()).toMatchObject({
      error: { code: 'revision_conflict' },
    });
    expect((await pick(defaults)).statusCode).toBe(409);
    expect((await pick({ ...defaults, edited_from: defaults })).statusCode).toBe(409);
    expect((await app.inject({ url })).json()).toEqual(first.json());
    expect((await settings()).specialist_skill.markdown_body).toBe(guidance);
    expect(read(database, ticket.id).workflow).toEqual(ticket.workflow);
    for (const key of ['/api/workers', '/api/skills']) {
      const body = database.read((sql) =>
        new ChiefResources().capture(sql, {} as FastifyRequest, key)!.read(),
      );
      expect(JSON.parse(JSON.stringify(body)), key).toEqual(
        (await app.inject({ url: key })).json(),
      );
    }
  } finally {
    await app.close();
  }
});
