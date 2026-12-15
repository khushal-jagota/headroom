import { write_create_ticket } from '../tickets/routes.ts';
import { create_measure } from '../measures/actions.ts';
import { write_value } from '../measures/manual.ts';
import { request_run, claim_run } from './run_actions.ts';
import { expect, test } from 'vitest';
import { read, fixture, manager, now, worker } from '../tests/ticket_fixture.ts';
import { CHIEF, OWNER, type Principal } from '../core/contracts.ts';
import { admitCommand } from '../core/authority/intake.ts';
import { create_source, set_responsible, submit_script } from './actions.ts';
import { admission } from './routes.ts';

// Existing runs never change source owner. Exercise the saved owner on both sides of transfer.
test('a Worker can build a source but loses access when its Manager takes it over', () => {
  const db = fixture();
  const parent: Principal = { kind: 'manager', id: manager(db, 'Supervisor') };
  const other: Principal = { kind: 'manager', id: manager(db, 'Other') };
  const author = db.write((tx) => {
    const body = {
      title: 'Draft measure',
      brief: 'Build it',
      worker_type: 'coding',
      ceiling_holder: OWNER,
    };
    admitCommand(tx, parent, 'POST', '/api/tickets', {}, body);
    return worker(String(write_create_ticket(tx, body, parent, now).id));
  });
  expect(read(db, author.id).manager_id).toBe(parent.id);
  const source = db.write((tx) => {
    admitCommand(
      tx,
      author,
      'POST',
      '/api/measure-sources',
      {},
      { responsible: author },
      admission,
    );
    return create_source(
      tx,
      {
        name: 'Draft',
        scope: { project_id: 'project_other', account: 'demo' },
        responsible: author,
      },
      { principal: author, now },
    );
  });
  const change = (actor: Principal, path: string, responsible = parent) =>
    db.read((sql) =>
      admitCommand(
        sql,
        actor,
        path === 'runs' ? 'POST' : 'PUT',
        '/api/measure-sources/:source_id/' + path,
        { source_id: source.id },
        { responsible },
        admission,
      ),
    );
  change(author, 'script');
  const pending = db.write((tx) => {
    submit_script(
      tx,
      source.id,
      { text: '// draft', expected_revision: source.source_revision },
      { principal: author, now },
    );
    return request_run(tx, source.id, {
      mode: 'test',
      history: null,
      expected_script_revision: 1,
      principal: author,
      now,
    });
  });
  for (const outside of [other, CHIEF])
    expect(() => change(parent, 'responsible', outside)).toThrow(
      expect.objectContaining({ code: 'agent_forbidden' }),
    );
  expect(() => change(author, 'responsible', parent)).toThrow(
    expect.objectContaining({ code: 'agent_forbidden' }),
  );
  change(parent, 'responsible');
  db.write((tx) =>
    set_responsible(tx, source.id, parent, {
      principal: parent,
      now,
      expected_responsibility_revision: source.responsibility_revision,
    }),
  );
  expect(db.write((tx) => claim_run(tx, pending.id, { now }))).toBeNull();
  for (const path of ['script', 'runs', 'responsible']) {
    for (const actor of [author, other])
      expect(() => change(actor, path)).toThrow(
        expect.objectContaining({ code: 'agent_forbidden' }),
      );
    for (const actor of [parent, CHIEF, OWNER]) change(actor, path);
  }

  // A manual measure has no source. Check the saved creator even when two Managers share a Project.
  const manual = db.write((tx) => {
    const definition = {
      origin: 'manual',
      kind: 'reading',
      name: 'Orders',
      project_id: 'project_vylo',
      unit: 'orders',
      timezone: 'UTC',
      period: null,
      formula: null,
      source_id: null,
    } as const;
    admitCommand(tx, parent, 'POST', '/api/measures', {}, definition, admission);
    return create_measure(tx, definition, now, parent);
  });
  const write = (actor: Principal) =>
    db.write((tx) => {
      const input = {
        operation: 'increment',
        delta: 1,
        basis: 'date',
        date: '2026-07-04',
        expected_definition_revision: 1,
        request_id: 'write',
      } as const;
      admitCommand(
        tx,
        actor,
        'POST',
        '/api/measures/:measure_id/manual-writes',
        { measure_id: manual.id },
        input,
        admission,
      );
      return write_value(tx, manual.id, input, actor, now);
    });
  expect(() => write(other)).toThrow(expect.objectContaining({ code: 'agent_forbidden' }));
  expect(write(parent).receipt.value).toBe(1);
});
