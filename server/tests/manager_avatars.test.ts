import Fastify, { type FastifyRequest } from 'fastify';
import { expect, test } from 'vitest';
import { fixture, fixture_path, now } from './ticket_fixture.ts';
import { OWNER } from '../core/contracts.ts';
import { TestClock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import { registerArea } from '../core/authority/register.ts';
import { installCompatibility } from '../core/http/compatibility.ts';
import { routes as manager_routes } from '../managers/routes.ts';
import { routes as worker_settings_routes } from '../worker_settings/routes.ts';
import { create_manager, delete_manager_rows, set_manager_settled } from '../managers/data.ts';
import { capture, providers } from '../resource_versions/registry.ts';
import type { AvatarsResponse } from '../managers/contracts.ts';

const clock = new TestClock(new Date(now * 1000).toISOString());

// Distinct risks: stored defaults must spread and stay put when another Manager goes, the two
// avatar writes must refuse keys outside the catalog and clear with null, and the one read
// must report every Manager, settled ones included, and an avatar edit must not move a settled
// Manager in the recent-first Settled list. No other test touches avatars.
test('Manager defaults spread and stay; owner choices and resets reach the one avatar read', async () => {
  const database = fixture();
  database.write((tx) =>
    tx.run("INSERT INTO manager_launch_defaults VALUES(1,'codex','gpt-6.1-sol',NULL)"),
  );
  const create = (title: string, project_id = 'project_vylo') =>
    database.write((tx) => create_manager(tx, { title, project_id, clock })).id;
  const a = create('Apple'),
    b = create('Birch', 'project_other'),
    c = create('Cedar');
  database.write((tx) => delete_manager_rows(tx, b));
  // Birch's toadstool and stern are free again; Apple and Cedar keep theirs.
  const d = create('Daisy', 'project_other');
  database.write((tx) => set_manager_settled(tx, c, { settled: true, principal: OWNER, clock }));

  const app = Fastify();
  installCompatibility(app);
  const config = loadConfig(undefined, {
    PLAN_TEST_MODE: '1',
    PLAN_DB_PATH: fixture_path(database),
  });
  for (const routes of [manager_routes, worker_settings_routes])
    registerArea(app, { prefix: '/api', routes }, { database, config, clock });
  const avatars = async () => {
    const response = await app.inject('/api/avatars');
    expect(response.statusCode, response.body).toBe(200);
    return response.json() as AvatarsResponse;
  };
  const revision = () =>
    database.read((sql) => capture(providers, sql, {} as FastifyRequest, '/api/avatars')!.revision);
  try {
    const centurion = { character: 'centurion', eyes: 'deadpan' };
    const chief = { avatar: centurion, avatar_default: centurion, colour: 'colour-gold' };
    const wizard = { character: 'wizard', eyes: 'round' };
    const racer = { character: 'racer', eyes: 'worried' };
    const toadstool = { character: 'toadstool', eyes: 'stern' };
    // Projects count in creation order then ID: Other is colour 1, Vylo colour 2.
    expect(await avatars()).toEqual({
      chief,
      managers: [
        { id: a, avatar: wizard, avatar_default: wizard, colour: 'colour-2' },
        { id: c, avatar: racer, avatar_default: racer, colour: 'colour-2' },
        { id: d, avatar: toadstool, avatar_default: toadstool, colour: 'colour-1' },
      ],
    });

    const before = revision();
    const updated_at = () =>
      database.read(
        (sql) =>
          sql.get<{ updated_at: number }>('SELECT updated_at FROM managers WHERE id=?', [c])!
            .updated_at,
      );
    const settled_at = updated_at();
    clock.set(new Date((now + 60) * 1000).toISOString());
    const ghost = { character: 'ghost', eyes: 'joy' };
    const chosen = await app.inject({
      method: 'PATCH',
      url: `/api/managers/${c}`,
      payload: { avatar: ghost },
    });
    expect(chosen.statusCode, chosen.body).toBe(200);
    expect((await avatars()).managers[1]).toEqual({
      id: c,
      avatar: ghost,
      avatar_default: racer,
      colour: 'colour-2',
    });
    expect(revision()).not.toBe(before);
    // A look is not work: the settled Manager keeps its place in the recent-first Settled list.
    expect(updated_at()).toBe(settled_at);
    for (const avatar of [
      { character: 'dragon', eyes: 'joy' },
      { character: 'ghost', eyes: 'sleepy' },
      { character: 'ghost' },
      { character: 'ghost', eyes: 'joy', hat: 'top' },
      'ghost',
    ]) {
      const refused = await app.inject({
        method: 'PATCH',
        url: `/api/managers/${c}`,
        payload: { avatar },
      });
      expect(refused.json().error.code, JSON.stringify(avatar)).toBe('validation');
    }
    expect((await avatars()).managers[1].avatar).toEqual(ghost);
    const reset = await app.inject({
      method: 'PATCH',
      url: `/api/managers/${c}`,
      payload: { avatar: null },
    });
    expect(reset.statusCode, reset.body).toBe(200);
    expect((await avatars()).managers[1].avatar).toEqual(racer);

    const put = (payload: Record<string, unknown>) =>
      app.inject({ method: 'PUT', url: '/api/workers/chief-of-staff/avatar', payload });
    const flare = { character: 'flare', eyes: 'spark' };
    const chief_choice = await put({ avatar: flare });
    expect(chief_choice.statusCode, chief_choice.body).toBe(200);
    expect(chief_choice.json()).toEqual({ ...chief, avatar: flare });
    for (const payload of [
      { avatar: { character: 'flare', eyes: 'x' } },
      {},
      { avatar: null, x: 1 },
    ])
      expect((await put(payload)).json().error.code).toBe('validation');
    expect((await avatars()).chief.avatar).toEqual(flare);
    expect((await put({ avatar: null })).json()).toEqual(chief);
    expect((await avatars()).chief).toEqual(chief);
  } finally {
    await app.close();
  }
});
