/** Machine identity changes never move a Ticket or change executor authority. */
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import type { BackendInstanceId } from '../drivers/core/identity.ts';
import { machine_can_run, machine_driver_kinds } from '../executor/machine_drivers.ts';
import type { TicketLocale } from '../tickets/contracts.ts';
import { MACHINE_ICONS, MACHINE_COLORS, type Machine } from './contracts.ts';

export function read_machine(sql: ReadSql, machine_id: string): Machine {
  const row = sql.get<Omit<Machine, 'is_home'> & { is_home: number }>(
    'SELECT * FROM machines WHERE machine_id=?',
    [machine_id],
  );
  if (!row) throw new PlannerError('validation', 'Unknown machine destination', { machine_id });
  return { ...row, is_home: Boolean(row.is_home) };
}

export function list_machines(sql: ReadSql): Machine[] {
  return sql
    .all<{ machine_id: string }>(
      'SELECT machine_id FROM machines ORDER BY is_home DESC,name,machine_id',
    )
    .map(({ machine_id }) => read_machine(sql, machine_id));
}

/** The stored locale is derived from the machine. Installed iPhone builds still read it. */
export function ticket_locale(machine_id: string): TicketLocale {
  return machine_id === HOME_MACHINE_ID ? 'vps' : 'external';
}

/** Where a new Ticket runs: the named machine, or the home. */
export function resolve_destination(
  sql: ReadSql,
  machine_id: string | null,
  backend: BackendInstanceId,
): { machine_id: string; locale: TicketLocale } {
  const selected = machine_id ?? HOME_MACHINE_ID;
  const machine = read_machine(sql, selected);
  if (!machine_can_run(machine_driver_kinds(sql, selected), backend))
    throw new PlannerError(
      'validation',
      `${machine.name} must report support for ${backend} before you can create a Ticket.`,
      {
        machine_id: selected,
        employee_backend: backend,
      },
    );
  return { machine_id: selected, locale: ticket_locale(selected) };
}

export function edit_machine(
  tx: TransactionSql,
  machine_id: string,
  body: Record<string, unknown>,
): Machine {
  const old = read_machine(tx, machine_id);
  if (Object.keys(body).some((key) => !['name', 'icon', 'color'].includes(key)))
    throw new PlannerError('validation', 'Only machine name, icon, and color are editable');
  const name = Object.hasOwn(body, 'name') ? body.name : old.name;
  const icon = Object.hasOwn(body, 'icon') ? body.icon : old.icon;
  const color = Object.hasOwn(body, 'color') ? body.color : old.color;
  const display_name = validated_machine_name(name);
  if (
    !MACHINE_ICONS.some((value) => value === icon) ||
    !MACHINE_COLORS.some((value) => value === color)
  )
    throw new PlannerError('validation', 'Unknown machine icon or color');
  tx.run('UPDATE machines SET name=?,icon=?,color=? WHERE machine_id=?', [
    display_name,
    icon as string,
    color as string,
    machine_id,
  ]);
  return read_machine(tx, machine_id);
}

export function validated_machine_name(value: unknown): string {
  // Match the stored label from its first through its last non-whitespace character.
  const name =
    typeof value === 'string'
      ? (value.match(
          /[^\p{White_Space}\u001c-\u001f](?:[\s\S]*[^\p{White_Space}\u001c-\u001f])?/u,
        )?.[0] ?? '')
      : '';
  if (!name || Array.from(name).length > 80)
    throw new PlannerError('validation', 'Machine name must contain 1 to 80 characters');
  return name;
}
