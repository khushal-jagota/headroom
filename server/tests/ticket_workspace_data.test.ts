/** Gap: old scratch tests prove Git safety, not end clock changes and active claims.
 * Reuse the populated Ticket database fixture. No provider, browser, or new host.
 */
import { expect, test } from 'vitest';
import { fixture, create, now } from './ticket_fixture.ts';
import {
  can_clean_workspace,
  ensure_workspace_activity,
  read_workspace_states,
} from '../ticket_workspaces/data.ts';

test('cleanup checks the current end clock and Worker claim', () => {
  const db = fixture();
  const ticket = create(db);
  db.write((sql) =>
    sql.run('UPDATE ticket_workspace_lifecycle SET ended_at=? WHERE ticket_id=?', [now, ticket.id]),
  );
  const expected = db.read(read_workspace_states).get(ticket.id)!;
  expect(db.read((sql) => can_clean_workspace(sql, expected))).toBe(true);
  db.write((sql) => ensure_workspace_activity(sql, ticket.id, now + 10));
  expect(db.read((sql) => can_clean_workspace(sql, expected))).toBe(false);
  const fresh = db.read(read_workspace_states).get(ticket.id)!;
  db.write((sql) =>
    sql.run("UPDATE ticket_step_attempts SET state='active' WHERE ticket_id=?", [ticket.id]),
  );
  expect(db.read((sql) => can_clean_workspace(sql, fresh))).toBe(false);
  db.write((sql) =>
    sql.run("UPDATE ticket_step_attempts SET state='queued' WHERE ticket_id=?", [ticket.id]),
  );
  expect(db.read((sql) => can_clean_workspace(sql, fresh))).toBe(true);
  db.write((sql) =>
    sql.run('UPDATE ticket_workspace_lifecycle SET deleted=1 WHERE ticket_id=?', [ticket.id]),
  );
  db.write((sql) => ensure_workspace_activity(sql, ticket.id, now + 30));
  expect(db.read(read_workspace_states).get(ticket.id)?.ended_at).toBe(now + 10);
});
