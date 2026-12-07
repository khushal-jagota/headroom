import { expect, test } from 'vitest';
import { create, fixture, now } from './ticket_fixture.ts';
import { apply } from '../tickets/core/apply.ts';
import { SignalPublicationCoordinator } from '../conversation/publication/coordinator.ts';
import { createSignalNavigationRuntime } from '../navigation/index.ts';

// Distinct gap: the navigation step recounts totals only when a conversation's
// addresses change. This checks that an event leaves them alone, and that a Ticket that
// gains and loses a conversation is still counted. Reuses the Ticket
// fixture and the real producer and navigation commit steps. No server or browser.
test('an event leaves the totals alone and an association change still recounts them', () => {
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
    for (const id of ['chief_conversation', 'ticket_conversation'])
      tx.run(
        `INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,access,created_at)
        VALUES(?,'codex','fixture','/synthetic','full',0)`,
        [id],
      );
    tx.run(
      "INSERT INTO agents(agent_key,conversation_id) VALUES('chief_of_staff','chief_conversation')",
    );
  });
  const ticket = create(database);
  // Stored navigation is a cache. A release must replace an old status word before
  // any list reads it, without rewriting the authoritative worker-step claim.
  database.write((tx) => {
    tx.run("UPDATE ticket_step_attempts SET state='active' WHERE ticket_id=? AND state!='closed'", [
      ticket.id,
    ]);
    tx.run("INSERT INTO navigation_records(kind,id,value) VALUES('ticket',?,?)", [
      ticket.id,
      JSON.stringify({ ticket_status: 'agent' }),
    ]);
  });
  producer = new SignalPublicationCoordinator({ database, require_runtime_ownership: () => {} });
  producer.bind_runtime(() => null);
  producer.initialize();
  navigation = createSignalNavigationRuntime(producer);
  navigation.attach();
  expect(
    database.read(
      (sql) =>
        JSON.parse(
          sql.get<{ value: string }>(
            "SELECT value FROM navigation_records WHERE kind='ticket' AND id=?",
            [ticket.id],
          )!.value,
        ).ticket_status,
    ),
  ).toBe('agent_owned');
  database.write((tx) =>
    apply(tx, 'conversation_started', ticket.id, {
      conversation_id: 'ticket_conversation',
      backend: 'codex',
      model: 'fixture',
      reasoning_effort: null,
      now,
    }),
  );
  const conversations = (id: string) =>
    database.read(
      (sql) =>
        JSON.parse(
          sql.get<{ value: string }>(
            "SELECT value FROM navigation_records WHERE kind='totals' AND id=?",
            [id],
          )?.value ?? '{"distinct_conversation_count":0}',
        ).distinct_conversation_count as number,
    );
  expect(conversations('chief:chief')).toBe(2);

  database.write((tx) => {
    tx.run(
      "INSERT INTO conversation_events VALUES('ticket_conversation',1,'agent_message','{}',0)",
    );
    tx.run(
      "UPDATE conversations SET latest_sequence=1 WHERE conversation_id='ticket_conversation'",
    );
  });
  expect(conversations('chief:chief')).toBe(2);

  // The Ticket moves to a new conversation and keeps the old one in its history.
  database.write((tx) => {
    tx.run(
      `INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,access,created_at)
      VALUES('later_conversation','codex','fixture','/synthetic','full',0)`,
    );
    apply(tx, 'conversation_link_cleared', ticket.id, {
      expected_conversation_id: 'ticket_conversation',
      now,
    });
    apply(tx, 'conversation_started', ticket.id, {
      conversation_id: 'later_conversation',
      backend: 'codex',
      model: 'fixture',
      reasoning_effort: null,
      now,
    });
  });
  expect(conversations('chief:chief')).toBe(3);
  database.write((tx) =>
    apply(tx, 'conversation_start_removed', ticket.id, {
      conversation_id: 'later_conversation',
      now,
    }),
  );
  expect(conversations('chief:chief')).toBe(2);
  navigation.close();
});
