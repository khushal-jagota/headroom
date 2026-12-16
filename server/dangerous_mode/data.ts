/** The owner's Dangerous mode switch, one row. No row means off. */
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';

export interface DangerousMode {
  enabled: boolean;
  /** Unix seconds of the last change, or null if it was never set. */
  changed_at: number | null;
}

export function read_dangerous_mode(sql: ReadSql): DangerousMode {
  const row = sql.get<{ enabled: number; changed_at: number }>(
    'SELECT enabled,changed_at FROM dangerous_mode WHERE id=1',
  );
  return row ? { enabled: row.enabled === 1, changed_at: row.changed_at } : NEVER_SET;
}

export function write_dangerous_mode(
  tx: TransactionSql,
  enabled: boolean,
  now: number,
): DangerousMode {
  tx.run(
    'INSERT INTO dangerous_mode (id,enabled,changed_at) VALUES (1,?,?) ' +
      'ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,changed_at=excluded.changed_at',
    [Number(enabled), now],
  );
  return { enabled, changed_at: now };
}

const NEVER_SET: DangerousMode = { enabled: false, changed_at: null };
