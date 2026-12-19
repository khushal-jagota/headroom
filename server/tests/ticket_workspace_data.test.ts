/** The filesystem cannot see home activity, including a task that outlives its turn.
 * Reuse the Ticket database to check the final veto and a stale cleanup request. */
import { expect, test } from 'vitest';
import { fixture, create, now } from './ticket_fixture.ts';
import {
  can_clean_workspace,
  read_workspace_states_for_tickets,
} from '../ticket_workspaces/data.ts';

test('cleanup waits for a Done Ticket to go idle without moving its finish', () => {
  const db = fixture();
  const ticket = create(db);
  const state = () => db.read((sql) => read_workspace_states_for_tickets(sql, [ticket.id])[0]!);
  db.write((sql) => {
    sql.run("UPDATE tickets SET stage='done',done_at=? WHERE id=?", [now, ticket.id]);
    sql.run(
      `INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at,identity_environment_variables)
      VALUES('followup','codex','/','full',?,?)`,
      [now, JSON.stringify([['PLAN_TICKET_ID', ticket.id]])],
    );
  });
  const expected = state();
  const allowed = () => db.read((sql) => can_clean_workspace(sql, expected));
  expect(allowed()).toBe(true);
  db.write((sql) =>
    sql.run("UPDATE ticket_step_attempts SET state='active' WHERE ticket_id=?", [ticket.id]),
  );
  expect(allowed()).toBe(false);
  db.write((sql) => {
    sql.run("UPDATE ticket_step_attempts SET state='closed' WHERE ticket_id=?", [ticket.id]);
    sql.run(`INSERT INTO conversation_lifecycle_facts(conversation_id,kind,identity,turn_number,operation,status)
      VALUES('followup','turn','1',1,'send','running')`);
  });
  expect(allowed()).toBe(false);
  db.write((sql) => {
    sql.run("INSERT INTO conversation_background_tasks VALUES('followup','job','Work')");
    sql.run(
      "UPDATE conversation_lifecycle_facts SET status='completed' WHERE conversation_id='followup'",
    );
  });
  expect(allowed()).toBe(false);
  db.write((sql) =>
    sql.run("DELETE FROM conversation_background_tasks WHERE conversation_id='followup'"),
  );
  expect(state()).toEqual(expected);
  expect(allowed()).toBe(true);
  db.write((sql) =>
    sql.run("UPDATE tickets SET stage='needs_brief',done_at=NULL WHERE id=?", [ticket.id]),
  );
  expect(allowed()).toBe(false);
});
