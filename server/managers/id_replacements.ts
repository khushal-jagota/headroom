import type { ReadSql } from '../core/database/contracts.ts';

/** Compatibility lookup for retained links and machine handoffs. */
export function current_manager_id(sql: ReadSql, id: string): string {
  return (
    sql.get<{ manager_id: string }>(
      'SELECT manager_id FROM manager_id_replacements WHERE legacy_id=?',
      [id],
    )?.manager_id ?? id
  );
}

export function previous_manager_id(sql: ReadSql, id: string): string | null {
  return (
    sql.get<{ legacy_id: string }>(
      'SELECT legacy_id FROM manager_id_replacements WHERE manager_id=?',
      [id],
    )?.legacy_id ?? null
  );
}
