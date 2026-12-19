// Distinct risk: the list reads join need words, scope and paging in the route. A page cut before
// need filtering, a done Ticket counted as waiting, or a lost not_shown count each mislead every
// agent that reads them. Hand-written navigation records pin each Ticket's facts; no conversation.
import Fastify from 'fastify';
import { expect, test } from 'vitest';
import { registerArea } from '../core/authority/register.ts';
import { loadConfig } from '../core/config.ts';
import { buildClock } from '../core/clock.ts';
import { installCompatibility } from '../core/http/compatibility.ts';
import { routes as tickets } from '../tickets/routes.ts';
import { routes as managers } from '../managers/routes.ts';
import { create, fixture, fixture_path, manager } from './ticket_fixture.ts';
import { TicketListResources } from '../tickets/resource_versions.ts';
import type { FastifyRequest } from 'fastify';

const owner = { kind: 'owner', id: 'owner' };
async function setup() {
  const database = fixture();
  const held = manager(database, 'Held work');
  manager(database, 'Settled work');
  database.write((tx) => tx.run("UPDATE managers SET settled=1 WHERE title='Settled work'"));
  const facts: Record<string, Record<string, unknown>> = {
    approve: { machine_id: 'other', ticket_status: 'awaiting_approval', updated_at: 90 },
    parked: { blocked: true, ticket_status: 'awaiting_approval', updated_at: 100 },
    working: { machine_id: 'other', ticket_status: 'agent_owned', updated_at: 300 },
    ready_old: { ticket_status: 'empty', updated_at: 200 },
    ready_new: { blocked: undefined, ticket_status: 'empty', updated_at: 400 },
    backlog: { ticket_status: 'awaiting_approval', is_backlogged: true, updated_at: 500 },
    done: {
      ticket_status: 'awaiting_approval',
      terminal: true,
      stage: 'done',
      created_at: 400,
      updated_at: 800,
    },
    both: {
      ticket_status: 'empty',
      stage: 'done',
      is_backlogged: true,
      terminal: true,
      created_at: 450,
      updated_at: 700,
    },
  };
  const ids: Record<string, string> = {};
  for (const [name, value] of Object.entries(facts)) {
    const ticket = create(database, { title: name, manager_id: held });
    ids[name] = ticket.id;
    database.write((tx) =>
      tx.run("INSERT OR REPLACE INTO navigation_records VALUES ('ticket',?,?)", [
        ticket.id,
        JSON.stringify({
          title: name,
          worker_type: 'coding',
          stage: 'needs_brief',
          manager_kind: 'manager',
          manager_id: held,
          ceiling_holder: owner,
          is_backlogged: false,
          terminal: false,
          machine_id: 'mac',
          blocked: false,
          stage_ownership: 'agent',
          created_at: value.updated_at,
          ...value,
        }),
      ]),
    );
  }
  // The earlier completion got a later edit. Neither creation nor update order is correct.
  database.write((tx) => {
    tx.run('UPDATE tickets SET done_at=500 WHERE id=?', [ids.done!]);
    tx.run('UPDATE tickets SET done_at=550 WHERE id=?', [ids.both!]);
  });
  const app = Fastify();
  installCompatibility(app);
  const config = loadConfig(undefined, {
    PLAN_TEST_MODE: '1',
    PLAN_DB_PATH: fixture_path(database),
  });
  for (const routes of [tickets, managers])
    registerArea(app, { prefix: '/api', routes }, { database, config, clock: buildClock(config) });
  await app.ready();
  const get = async (path: string) => (await app.inject(`/api${path}`)).json();
  const names = (body: { tickets: { id: string; needs: string }[] }) =>
    body.tickets.map((row) => `${Object.keys(ids).find((k) => ids[k] === row.id)}:${row.needs}`);
  return { app, database, held, ids, get, names };
}

test('the live list orders by need, pages after need filtering, and counts what it hides', async () => {
  const f = await setup();
  try {
    const live = await f.get('/tickets?detail=summary&scope=live');
    expect(f.names(live)).toEqual([
      'approve:owner_approval',
      'working:working',
      'ready_new:ready',
      'ready_old:ready',
      'parked:blocked',
    ]);
    expect(live.tickets.at(-1)).toMatchObject({ ceiling_holder: owner, blocked: true });

    // The unblocked filter excludes both a parked proposal and missing blocker data.
    const mac = '/tickets?detail=summary&scope=live&machine_id=mac';
    expect(f.names(await f.get(mac))).toEqual([
      'ready_new:ready',
      'ready_old:ready',
      'parked:blocked',
    ]);
    const available = await f.get(`${mac}&unblocked=true&limit=1`);
    expect(f.names(available)).toEqual(['ready_old:ready']);
    expect(available.page.match_count).toBe(1);
    expect(live.page.not_shown).toEqual({ backlog: 1, done: 2 });

    // The CLI self-read uses a separate route. Summary-only coverage cannot prove that
    // this boundary includes live state when a claim remains out after its turn stops.
    f.database.write((tx) =>
      tx.run(
        "UPDATE ticket_step_attempts SET state='active' WHERE ticket_id=? AND state!='closed'",
        [f.ids.working!],
      ),
    );
    const self = await f.get(`/tickets/${f.ids.working}/worker-self`);
    expect(self).toMatchObject({
      ticket_status: 'agent_owned',
      agent_state: 'idle',
      needs: 'working',
    });
    expect(live.tickets.find((row: { id: string }) => row.id === f.ids.working)).toMatchObject({
      ticket_status: 'agent_owned',
      agent_state: 'idle',
    });

    const ready = await f.get('/tickets?detail=summary&needs=ready&limit=1');
    expect(f.names(ready)).toEqual(['ready_new:ready']);
    expect(ready.page).toMatchObject({ match_count: 2, next_offset: 1 });

    // A hidden Ticket counts only when the needs filter would show it.
    const hidden = await f.get('/tickets?detail=summary&needs=backlog');
    expect(hidden.tickets).toEqual([]);
    expect(hidden.page.not_shown).toEqual({ backlog: 1, done: 0 });

    const done = await f.get('/tickets?detail=summary&scope=done');
    expect(f.names(done)).toEqual(['both:done', 'done:done']);
    expect(done.tickets).toMatchObject([{ is_backlogged: true }, { awaiting_approval: false }]);
    expect(done.page.not_shown).toBeUndefined();
    const backlog = await f.get('/tickets?detail=summary&scope=backlog');
    expect(f.names(backlog)).toEqual(['backlog:backlog']);

    // Search reads the stored field values, here the brief every fixture Ticket shares.
    const found = await f.get('/tickets?detail=summary&scope=all&needs=done&search=agreed%20brief');
    expect(f.names(found)).toEqual(['both:done', 'done:done']);

    const mixed = await f.app.inject('/api/tickets?detail=summary&scope=all&is_backlogged=true');
    expect(mixed.statusCode).toBe(400);

    const bad = await f.app.inject('/api/tickets?detail=summary&needs=waiting');
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.detail).toMatchObject({
      needs: 'waiting',
      allowed: expect.arrayContaining(['owner_approval', 'done']),
    });
  } finally {
    await f.app.close();
  }
});

// Distinct risk: the installed iPhone app cannot change with the server. Its three exact list
// requests must keep their filters and use completion order only for Done. The phone reads the same lists as
// versioned resources, so a provider that filters or annotates differently shows other Tickets.
test('the iPhone and older CLI list requests without scope or needs keep the flag behaviour', async () => {
  const f = await setup();
  try {
    const base = `/tickets?detail=summary&limit=30&offset=0`;
    const holder = `manager_kind=manager&manager_id=${f.held}`;
    const active = await f.get(`${base}&is_backlogged=false&${holder}`);
    expect(f.names(active)).toEqual([
      'approve:owner_approval',
      'parked:blocked',
      'ready_old:ready',
      'working:working',
      'ready_new:ready',
    ]);
    expect(active.page.not_shown).toBeUndefined();
    expect(f.names(await f.get(`${base}&is_backlogged=true&${holder}`))).toEqual([
      'backlog:backlog',
    ]);
    const done = await f.get(`${base}&include_terminal=true&stage=done&${holder}`);
    expect(f.names(done)).toEqual(['both:done', 'done:done']);
    expect(done.tickets.map((row: { activity_at: number }) => row.activity_at)).toEqual([550, 500]);
    // An older panels CLI sends these.
    expect(f.names(await f.get(`${base}&active=true`))).toEqual([
      'approve:owner_approval',
      'parked:blocked',
      'ready_old:ready',
      'working:working',
      'ready_new:ready',
    ]);
    expect(f.names(await f.get(`${base}&ticket_status=awaiting_approval`))).toEqual([
      'approve:owner_approval',
      'parked:blocked',
      'backlog:backlog',
    ]);
    expect(f.names(await f.get(`${base}&exclude_ticket_status=agent_owned`))).toEqual([
      'approve:owner_approval',
      'parked:blocked',
      'ready_old:ready',
      'ready_new:ready',
      'backlog:backlog',
    ]);
    expect((await f.app.inject(`/api${base}&active=true&is_backlogged=true`)).statusCode).toBe(400);
    expect((await f.app.inject(`/api${base}&active=true&scope=live`)).statusCode).toBe(400);
    const resources = new TicketListResources();
    const capture = (key: string) =>
      f.database.read((sql) => resources.capture(sql, {} as FastifyRequest, key)?.read() ?? null);
    for (const filter of [
      'is_backlogged=false',
      'is_backlogged=true',
      'include_terminal=true&stage=done',
    ])
      for (const key of [
        `/api${base}&${filter}&${holder}`,
        `/api/tickets?detail=summary&limit=2&offset=1&${filter}&${holder}`,
        `/api${base}&${filter}&manager_kind=chief`,
      ]) {
        const body = capture(key);
        expect(body, key).not.toBeNull();
        expect(JSON.parse(JSON.stringify(body)), key).toEqual((await f.app.inject(key)).json());
      }
    for (const key of [
      '/api/tickets?detail=summary&scope=live',
      '/api/tickets?detail=summary&stage=done',
      '/api/tickets?detail=summary&manager_kind=manager',
      '/api/tickets?detail=summary&manager_kind=chief&manager_id=other',
      '/api/tickets?detail=full',
    ])
      expect(capture(key), key).toBeNull();
  } finally {
    await f.app.close();
  }
});

test('Manager reads count needs over every Ticket and leave done and backlog out of waiting words', async () => {
  const f = await setup();
  try {
    const list = await f.get('/managers?detail=summary&settled=false');
    expect(list.managers).toHaveLength(1);
    expect(list.managers[0].ticket_needs).toEqual({
      owner_approval: 1,
      blocked: 1,
      working: 1,
      ready: 2,
      backlog: 1,
      done: 2,
    });
    expect(list.managers[0].ticket_rollup).toBeUndefined();
    expect(list.page.not_shown).toEqual({ settled: 1 });
    const one = await f.get(`/managers?detail=full&id=${f.held}`);
    expect(one).toMatchObject({ ticket_needs: list.managers[0].ticket_needs });
  } finally {
    await f.app.close();
  }
});
