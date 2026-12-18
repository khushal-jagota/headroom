import { validate_recap } from '../tickets/logic/recap.ts';
/** Manager readers and launch writer used by Ticket message delivery. */
import { apply } from '../tickets/core/apply.ts';
import { parse_numeric_json } from '../core/http/numeric_json.ts';
import { ID_PREFIXES, newId } from '../core/ids.ts';
import { validate_launch_configuration } from './launch_settings.ts';
import { isDeepStrictEqual } from 'node:util';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { Principal } from '../core/contracts.ts';
import type { Clock } from '../core/clock.ts';
import { PlannerError } from '../core/contracts.ts';
import {
  capture_ticket_attention,
  forget_notification_subject,
} from '../notifications/attention.ts';
import { requireAbove } from '../core/authority/service.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import { new_manager_default_avatar } from './avatars.ts';
import type { Avatar, ManagerColour } from './logic/avatar.ts';
import type {
  Manager,
  ManagerLaunchConfiguration,
  ManagerRead,
  ManagerPageDocument,
} from './contracts.ts';
interface ManagerRow {
  id: string;
  title: string;
  goal: string;
  recap: string;
  recap_updated_at: number | null;
  project_id: string;
  project_name: string;
  manager_backend: string;
  manager_model: string;
  manager_reasoning_effort: string | null;
  settled: number;
  created_at: number;
  updated_at: number;
  launch_configuration_is_explicit: number;
  page: string | null;
  page_revision: number;
}
export function manager_agent_key(id: string): string {
  return `manager_${id}`;
}
export function read_manager(sql: ReadSql, id: string): ManagerRead {
  const row = sql.get<ManagerRow>(
    'SELECT managers.*, projects.name AS project_name FROM managers ' +
      'JOIN projects ON projects.id=managers.project_id WHERE managers.id=?',
    [id],
  );
  if (!row) throw new PlannerError('not_found', 'manager not found', { id });
  const item: Manager = {
    id: row.id,
    title: row.title,
    goal: row.goal,
    recap: row.recap,
    recap_updated_at: row.recap_updated_at,
    project_id: row.project_id,
    project_name: row.project_name,
    settled: Boolean(row.settled),
    created_at: row.created_at,
    updated_at: row.updated_at,
    page: row.page ? (parse_numeric_json(row.page) as ManagerPageDocument) : null,
    page_revision: row.page_revision,
    launch_configuration_is_explicit: Boolean(row.launch_configuration_is_explicit),
    manager_launch_configuration: {
      employee_backend: parse_backend_instance_id(row.manager_backend),
      employee_launch_model: row.manager_model,
      employee_launch_reasoning_effort: row.manager_reasoning_effort,
    },
    manager_agent_key: manager_agent_key(id),
  };
  return { item };
}
export function update_manager_launch_configuration(
  tx: TransactionSql,
  id: string,
  configuration: ManagerLaunchConfiguration,
  options: {
    principal: Principal;
    clock: Clock;
    expected_configuration?: ManagerLaunchConfiguration | null;
    explicit_choice?: boolean;
  },
): Manager {
  const current = read_manager(tx, id).item;
  if (
    options.expected_configuration != null &&
    !isDeepStrictEqual(current.manager_launch_configuration, options.expected_configuration)
  ) {
    return current;
  }
  tx.run(
    'UPDATE managers SET manager_backend=?, manager_model=?, manager_reasoning_effort=?, ' +
      'updated_at=?, launch_configuration_is_explicit=CASE WHEN ? THEN 1 ' +
      'ELSE launch_configuration_is_explicit END WHERE id=?',
    [
      configuration.employee_backend,
      configuration.employee_launch_model,
      configuration.employee_launch_reasoning_effort,
      options.clock.nowUnix(),
      Number(options.explicit_choice ?? false),
      id,
    ],
  );
  return read_manager(tx, id).item;
}

export function read_launch_defaults(sql: ReadSql): ManagerLaunchConfiguration {
  const row = sql.get<ManagerLaunchConfiguration>(
    'SELECT employee_backend, employee_launch_model, employee_launch_reasoning_effort ' +
      'FROM manager_launch_defaults WHERE singleton=1',
  );
  if (!row) throw new PlannerError('validation', 'Manager launch defaults are absent');
  return { ...row, employee_backend: parse_backend_instance_id(row.employee_backend) };
}
export function update_launch_defaults(
  tx: TransactionSql,
  configuration: ManagerLaunchConfiguration,
): ManagerLaunchConfiguration {
  validate_launch_configuration(tx, configuration);
  tx.run(
    'UPDATE manager_launch_defaults SET employee_backend=?, employee_launch_model=?, employee_launch_reasoning_effort=? WHERE singleton=1',
    [
      configuration.employee_backend,
      configuration.employee_launch_model,
      configuration.employee_launch_reasoning_effort,
    ],
  );
  return read_launch_defaults(tx);
}
export function create_manager(
  tx: TransactionSql,
  options: { title: string; project_id: string; goal?: string; clock: Clock },
): Manager {
  if (!options.title) throw new PlannerError('validation', 'item title is required', {});
  const id = newId(ID_PREFIXES.manager);
  const now = options.clock.nowUnix();
  if (!tx.get('SELECT 1 FROM projects WHERE id=?', [options.project_id])) {
    throw new PlannerError('validation', 'invalid project_id', { project_id: options.project_id });
  }
  tx.run('INSERT INTO agents(agent_key, conversation_id) VALUES (?, NULL)', [
    manager_agent_key(id),
  ]);
  const defaults = read_launch_defaults(tx);
  const avatar = new_manager_default_avatar(tx);
  tx.run(
    'INSERT INTO managers (id, title, goal, project_id, manager_backend, manager_model, manager_reasoning_effort, created_at, updated_at, sidebar_position, avatar_default_character, avatar_default_eyes, colour_default) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sidebar_position),-1)+1 FROM managers), ?, ?, ?)',
    [
      id,
      options.title,
      options.goal ?? '',
      options.project_id,
      defaults.employee_backend,
      defaults.employee_launch_model,
      defaults.employee_launch_reasoning_effort,
      now,
      now,
      avatar.character,
      avatar.eyes,
      avatar.colour,
    ],
  );
  return read_manager(tx, id).item;
}
export function update_manager(
  tx: TransactionSql,
  id: string,
  options: {
    edits: Record<string, string | null>;
    clock: Clock;
    /** This write empties the recap because a fresh one was asked for. */
    recap_requested?: boolean;
    /** The owner's avatar choice; null clears it, so the stored default shows. */
    avatar?: Avatar | null;
    colour?: ManagerColour | null;
  },
): Manager {
  const allowed = ['title', 'goal', 'recap', 'project_id'];
  const invalid = Object.keys(options.edits)
    .filter((field) => !allowed.includes(field))
    .sort();
  if (invalid.length)
    throw new PlannerError('validation', 'field is not an editable item field', {
      field: invalid[0],
    });
  read_manager(tx, id);
  if (
    'project_id' in options.edits &&
    (options.edits.project_id === null ||
      !tx.get('SELECT 1 FROM projects WHERE id=?', [options.edits.project_id!]))
  ) {
    throw new PlannerError('validation', 'invalid project_id', {
      project_id: options.edits.project_id,
    });
  }
  const fields = Object.keys(options.edits);
  const now = options.clock.nowUnix();
  const values: (string | number | null)[] = fields.map((field) => options.edits[field]!);
  if ('recap' in options.edits) {
    validate_recap(options.edits.recap ?? '');
    fields.push('recap_updated_at');
    values.push(options.edits.recap != null && options.edits.recap.trim() ? now : null);
    fields.push('recap_requested_at');
    values.push(options.recap_requested ? now : null);
  }
  // An avatar is how the Manager looks, not work on it: it leaves updated_at, which orders
  // the Settled list, as it was.
  if (options.colour !== undefined)
    tx.run('UPDATE managers SET colour=? WHERE id=?', [options.colour, id]);
  if (options.avatar !== undefined)
    tx.run('UPDATE managers SET avatar_character=?, avatar_eyes=? WHERE id=?', [
      options.avatar?.character ?? null,
      options.avatar?.eyes ?? null,
      id,
    ]);
  if (fields.length) {
    tx.run(
      `UPDATE managers SET ${fields.map((field) => `${field}=?`).join(', ')}, updated_at=? WHERE id=?`,
      [...values, now, id],
    );
    if ('project_id' in options.edits) apply(tx, 'manager_project_changed', id, now);
  }
  return read_manager(tx, id).item;
}
export function require_manager_can_delete(sql: ReadSql, id: string): Manager {
  const item = read_manager(sql, id).item;
  if (
    sql.get(
      "SELECT 1 FROM measure_sources WHERE responsible_kind='manager' AND responsible_manager_id=? LIMIT 1",
      [id],
    )
  )
    throw new PlannerError(
      'validation',
      'Manager is responsible for measure sources; reassign them first',
    );
  const tickets = sql.all<{ id: string }>('SELECT id FROM tickets WHERE manager_id=? ORDER BY id', [
    id,
  ]);
  if (tickets.length)
    throw new PlannerError('validation', 'manager has child tickets', {
      manager_id: id,
      ticket_ids: tickets.map((row) => row.id),
    });
  return item;
}
export function delete_manager_rows(
  tx: TransactionSql,
  id: string,
): { manager_id: string; title: string } {
  const item = require_manager_can_delete(tx, id);
  const held = tx.get<{ id: string }>(
    "SELECT id FROM tickets WHERE json_extract(ceiling_holder, '$.kind')='manager' AND json_extract(ceiling_holder, '$.id')=? ORDER BY id LIMIT 1",
    [id],
  );
  if (held)
    throw new PlannerError(
      'validation',
      'Manager cannot be deleted while it holds a Ticket ceiling',
      { manager_id: id, held_ticket_id: held.id },
    );
  tx.run('DELETE FROM managers WHERE id=?', [id]);
  tx.run('DELETE FROM agents WHERE agent_key=?', [item.manager_agent_key]);
  forget_notification_subject(tx, 'manager', id);
  forget_notification_subject(tx, 'agent', item.manager_agent_key);
  return { manager_id: id, title: item.title };
}
export function set_manager_settled(
  tx: TransactionSql,
  id: string,
  options: { settled: boolean; principal: Principal; clock: Clock },
): Manager {
  if (id === 'chief') throw new PlannerError('validation', 'Chief can never be settled');
  const manager = read_manager(tx, id).item;
  requireAbove(tx, options.principal, { kind: 'manager', id });
  const now = options.clock.nowUnix();
  tx.run('UPDATE managers SET settled=?, updated_at=? WHERE id=?', [
    Number(options.settled),
    now,
    id,
  ]);
  // The parent changes whether its current conversations need an answer, even without a new event.
  if (manager.settled !== options.settled)
    for (const ticket of tx.all<{ id: string }>(
      "SELECT id FROM tickets WHERE manager_id=? AND conversation_id IS NOT NULL AND stage!='done' AND is_backlogged=0 AND integrity_error_reason IS NULL",
      [id],
    ))
      capture_ticket_attention(tx, ticket.id, now);
  return read_manager(tx, id).item;
}
