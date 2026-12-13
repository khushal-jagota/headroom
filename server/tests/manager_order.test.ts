import Fastify from 'fastify';
import { expect, test } from 'vitest';
import { fixture, fixture_path, now, worker } from './ticket_fixture.ts';
import { createDatabase } from '../core/database/index.ts';
import { CHIEF, OWNER, type RequestContext } from '../core/contracts.ts';
import { TestClock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import { registerArea } from '../core/authority/register.ts';
import { installCompatibility } from '../core/http/compatibility.ts';
import { routes } from '../managers/routes.ts';
import { create_manager, set_manager_settled } from '../managers/data.ts';
import { order_manager, read_manager_order } from '../managers/order.ts';
import { SignalPublicationCoordinator } from '../conversation/publication/coordinator.ts';
import { createSignalNavigationRuntime } from '../navigation/index.ts';
import { readContent } from '../navigation/views/read.ts';
import type { ViewRequest } from '../../web/src/lib/navigation/contracts.ts';

const clock = new TestClock(new Date(now * 1000).toISOString());
const owner: RequestContext = { principal: OWNER, conversationId: null };

// Gap: existing Manager tests never move a Manager. This reuses the Ticket database
// and navigation runtime to prove route -> transaction -> ordered publication, without a listener.
test('one committed Manager order survives reopen and owns the navigation window and lists', async () => {
  let producer: SignalPublicationCoordinator | undefined;
  let navigation: ReturnType<typeof createSignalNavigationRuntime> | undefined;
  const database = fixture({
    commitSteps: [
      (tx) => producer?.finalize_signal(tx),
      (tx) => navigation?.navigationCommitStep(tx),
    ],
  });
  database.write((tx) => {
    tx.run("INSERT INTO navigation_meta VALUES(1,'source',7,'view-epoch',0)");
    tx.run('INSERT INTO chief_page(singleton) VALUES(1)');
    tx.run("INSERT INTO manager_launch_defaults VALUES(1,'codex','gpt-6.1-sol',NULL)");
  });
  const create = (title: string) =>
    database.write((tx) => create_manager(tx, { title, project_id: 'project_vylo', clock })).id;
  const a = create('A'),
    b = create('B'),
    c = create('C');
  database.write((tx) => {
    tx.run('INSERT INTO manager_id_replacements VALUES (?,?), (?,?)', ['si_a', a, 'si_c', c]);
  });
  producer = new SignalPublicationCoordinator({ database, require_runtime_ownership: () => {} });
  producer.bind_runtime(() => null);
  producer.initialize();
  navigation = createSignalNavigationRuntime(producer);
  navigation.attach();
  const request: ViewRequest = {
    projection_version: 8,
    scope_generation: 0,
    locale: 'en-US',
    selected: null,
    selected_conversation_id: null,
    windows: [
      {
        section: 'rail_parents',
        owner: null,
        group: 'all',
        child_filter: 'all',
        anchor: null,
        direction: 'after',
        limit: 60,
      },
    ],
  };
  const window = () =>
    database.read((sql) => readContent(sql, request)[1].windows[0]!.members.map((row) => row.id));
  const all = () => database.read((sql) => read_manager_order(sql).map((row) => row.id));
  const app = Fastify();
  installCompatibility(app);
  const config = loadConfig(undefined, {
    PLAN_TEST_MODE: '1',
    PLAN_DB_PATH: fixture_path(database),
  });
  registerArea(app, { prefix: '/api', routes }, { database, config, clock });
  try {
    expect(all()).toEqual([a, b, c]);
    expect(window()).toEqual([a, b, c]);
    const revision = database.read(
      (sql) => sql.get<{ revision: number }>('SELECT revision FROM navigation_meta')!.revision,
    );
    const moved = await app.inject({
      method: 'PATCH',
      url: '/api/managers/si_c/order',
      payload: { before: 'si_a' },
    });
    expect(moved.statusCode, moved.body).toBe(200);
    expect(moved.json().managers.map((row: { id: string }) => row.id)).toEqual([c, a, b]);
    expect(window()).toEqual([c, a, b]);
    expect(
      database.read(
        (sql) => sql.get<{ revision: number }>('SELECT revision FROM navigation_meta')!.revision,
      ),
    ).toBeGreaterThan(revision);
    const summary = await app.inject('/api/managers?detail=summary');
    const full = await app.inject('/api/managers?detail=full');
    for (const response of [summary, full])
      expect(response.json().managers.map((row: { id: string }) => row.id)).toEqual([c, a, b]);
    database.write((tx) =>
      order_manager(tx, c, { after: a }, { principal: CHIEF, conversationId: null }),
    );
    expect(window()).toEqual([a, c, b]);
    const d = create('D');
    expect(window()).toEqual([a, c, b, d]);
    database.write((tx) => set_manager_settled(tx, c, { settled: true, principal: OWNER, clock }));
    expect(window()).toEqual([a, b, d]);
    database.write((tx) => set_manager_settled(tx, c, { settled: false, principal: OWNER, clock }));
    expect(window()).toEqual([a, c, b, d]);
    database.write((tx) => tx.run('DELETE FROM managers WHERE id=?', [b]));
    expect(window()).toEqual([a, c, d]);
    const next = create('E');
    expect(window()).toEqual([a, c, d, next]);
    const reopened = createDatabase(fixture_path(database));
    try {
      expect(reopened.read((sql) => read_manager_order(sql).map((row) => row.id))).toEqual([
        a,
        c,
        d,
        next,
      ]);
    } finally {
      reopened.close();
    }
    for (const payload of [
      {},
      { before: a, after: d },
      { before: c },
      { before: 'missing' },
      { before: 42 },
      { before: a, extra: true },
    ]) {
      const response = await app.inject({
        method: 'PATCH',
        url: `/api/managers/${c}/order`,
        payload,
      });
      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(all()).toEqual([a, c, d, next]);
    }
    const missing = await app.inject({
      method: 'PATCH',
      url: '/api/managers/missing/order',
      payload: { before: a },
    });
    expect(missing.statusCode).toBe(404);
    // The mutation's own gate also rejects direct agent calls, independent of HTTP admission.
    for (const principal of [{ kind: 'manager' as const, id: a }, worker('t_any')])
      expect(() =>
        database.write((tx) =>
          order_manager(tx, c, { before: a }, { principal, conversationId: null }),
        ),
      ).toThrow(expect.objectContaining({ code: 'agent_forbidden' }));
    expect(all()).toEqual([a, c, d, next]);
  } finally {
    await app.close();
    navigation.close();
  }
});
