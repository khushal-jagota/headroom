// Risk: a turn that starts ahead of the step opener, such as a person's message, takes the
// attempt. Its failure then errors a step that never ran, and its end parks the attempt as
// waiting while the opener is still held. The behavior suite cannot hold the opener behind a
// running turn, so this drives the report directly against real SQLite.
import { expect, test } from 'vitest';
import { report_ticket_turns } from '../tickets/turn_reports.ts';
import { LIFECYCLE_CONTRACT_VERSION } from '../conversation/record/lifecycle.ts';
import { fixture, create, start_step, now } from './ticket_fixture.ts';

function turn(turn_number: number, status: string) {
  return {
    conversation_id: 'conv',
    facts: [
      {
        kind: 'turn',
        identity: String(turn_number),
        turn_number,
        operation: 'turn',
        status,
        provider_identity: null,
      },
    ],
    receipt_sequences: [],
    contract_version: LIFECYCLE_CONTRACT_VERSION,
  } as unknown as Parameters<typeof report_ticket_turns>[1];
}

test('a turn follows the attempt only once the opener reached the conversation', () => {
  const db = fixture();
  const ticket = create(db);
  start_step(db, ticket.id);
  const attempt = () =>
    db.read((sql) =>
      sql.get<{ state: string; turn_number: number | null; opener_message_id: string }>(
        "SELECT state,turn_number,opener_message_id FROM ticket_step_attempts WHERE ticket_id=? AND state!='closed'",
        [ticket.id],
      ),
    )!;
  db.write((tx) => {
    tx.run(
      "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at) VALUES('conv','codex','/','full',0)",
    );
    tx.run("UPDATE tickets SET conversation_id='conv' WHERE id=?", [ticket.id]);
  });
  // A person's turn runs and fails before the opener arrives: the attempt does not move.
  db.write((tx) => report_ticket_turns(tx, turn(1, 'running'), now));
  db.write((tx) => report_ticket_turns(tx, turn(1, 'failed'), now));
  expect(attempt()).toMatchObject({ state: 'active', turn_number: null });
  // An uncertain outcome shares the opener's sender index but is not a receipt.
  db.write((tx) =>
    tx.run(
      "INSERT INTO conversation_events VALUES('conv',1,'prompt_delivery_uncertain',json_object('sender_message_id',?),0)",
      [attempt().opener_message_id],
    ),
  );
  db.write((tx) => report_ticket_turns(tx, turn(2, 'running'), now));
  expect(attempt().turn_number).toBeNull();
  // The opener's own turn takes the attempt, and its end makes the attempt wait.
  db.write((tx) =>
    tx.run(
      "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) VALUES('conv',2,'prompt',json_object('sender_message_id',?),0)",
      [attempt().opener_message_id],
    ),
  );
  db.write((tx) => report_ticket_turns(tx, turn(2, 'running'), now));
  expect(attempt()).toMatchObject({ state: 'active', turn_number: 2 });
  db.write((tx) => report_ticket_turns(tx, turn(2, 'completed'), now));
  expect(attempt()).toMatchObject({ state: 'waiting', turn_number: 2 });
});
