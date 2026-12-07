import { expect, test } from 'vitest';
import { create, fixture, now } from './ticket_fixture.ts';
import { apply } from '../tickets/core/apply.ts';
import { OWNER } from '../core/contracts.ts';
import { SignalPublicationCoordinator } from '../conversation/publication/coordinator.ts';
import { createSignalNavigationRuntime } from '../navigation/index.ts';
import type { Database } from '../core/database/contracts.ts';

// Distinct gap: a start keeps the stored rail list instead of building it again. Nothing else
// proves that the kept list still takes in what changed across the restart, or that a change of
// navigation code still builds the list again. Reuses the Ticket fixture and the real producer
// and navigation commit steps. No server or browser.
test('a restart keeps the rail list, takes in what changed, and rebuilds for new code', () => {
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
    tx.run(
      `INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,access,created_at)
      VALUES('ticket_conversation','codex','fixture','/synthetic','full',0)`,
    );
  });
  const ticket = create(database);
  database.write((tx) =>
    apply(tx, 'conversation_started', ticket.id, {
      conversation_id: 'ticket_conversation',
      backend: 'codex',
      model: 'fixture',
      reasoning_effort: null,
      now,
    }),
  );
  const working = { turn: true };
  const start = () => {
    navigation?.close();
    navigation = undefined;
    producer = new SignalPublicationCoordinator({ database, require_runtime_ownership: () => {} });
    producer.bind_runtime(() =>
      working.turn
        ? { pending_permission_ask_ids: new Set(), pending_user_input_questions: new Map() }
        : null,
    );
    producer.initialize();
    const runtime = createSignalNavigationRuntime(producer);
    runtime.attach();
    navigation = runtime;
  };
  start();
  const epoch = () => meta(database).epoch;
  const first = epoch();
  expect(record(database, 'ticket', ticket.id).ceiling_label).toBe('What Changes');
  expect(
    record(database, 'conversation', 'ticket_conversation').attention.current.signal.working,
  ).toBe(true);

  // The old server stops with the turn running. A write lands while navigation is detached.
  navigation!.close();
  navigation = undefined;
  database.write((tx) =>
    apply(tx, 'edit', ticket.id, {
      edit: { title: 'Renamed' },
      title_max_chars: 200,
      principal: OWNER,
      now,
    }),
  );
  working.turn = false;
  start();
  expect(epoch()).toBe(first);
  expect(record(database, 'ticket', ticket.id).title).toBe('Renamed');
  expect(
    record(database, 'conversation', 'ticket_conversation').attention.current.signal.working,
  ).toBe(false);

  // New navigation code: the stored fingerprint no longer matches, so the list is built again.
  database.write((tx) => tx.run("UPDATE navigation_derivation SET fingerprint='older code'"));
  start();
  expect(epoch()).not.toBe(first);
  expect(record(database, 'ticket', ticket.id).title).toBe('Renamed');
});

function meta(database: Database) {
  return database.read((sql) => sql.get<{ epoch: string }>('SELECT epoch FROM navigation_meta')!);
}
function record(database: Database, kind: string, id: string) {
  return database.read((sql) =>
    JSON.parse(
      sql.get<{ value: string }>('SELECT value FROM navigation_records WHERE kind=? AND id=?', [
        kind,
        id,
      ])!.value,
    ),
  );
}
