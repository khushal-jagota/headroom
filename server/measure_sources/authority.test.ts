import { request_run, claim_run } from './run_actions.ts';
import { expect, test } from 'vitest';
import { create, fixture, manager, now, worker } from '../tests/ticket_fixture.ts';
import { CHIEF, OWNER, type Principal } from '../core/contracts.ts';
import { admitCommand } from '../core/authority/intake.ts';
import { create_source, set_responsible, submit_script } from './actions.ts';
import { admission } from './routes.ts';

// Existing runs never change source owner. Exercise the saved owner on both sides of transfer.
test('a Worker can build a source but loses access when its Manager takes it over', () => {
  const db = fixture();
  const parent: Principal = { kind: 'manager', id: manager(db, 'Supervisor') };
  const other: Principal = { kind: 'manager', id: manager(db, 'Other') };
  const author = worker(create(db, { manager_id: parent.id, stated_holder: OWNER }).id);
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
  const change = (actor: Principal, path: string) =>
    db.read((sql) =>
      admitCommand(
        sql,
        actor,
        path === 'runs' ? 'POST' : 'PUT',
        '/api/measure-sources/:source_id/' + path,
        { source_id: source.id },
        {},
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
});
