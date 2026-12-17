import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { RequestContext } from '../core/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { requireAbove } from '../core/authority/service.ts';
import { move_manager } from './logic/order.ts';
import { current_manager_id } from './id_replacements.ts';
import type { ManagerOrderEntry, ManagerOrderPlacement } from './contracts.ts';

export function read_manager_order(sql: ReadSql): ManagerOrderEntry[] {
  return sql
    .all<{ id: string; title: string; settled: number }>(
      'SELECT id,title,settled FROM managers ORDER BY sidebar_position,id',
    )
    .map((row) => ({ ...row, settled: Boolean(row.settled) }));
}

export function order_manager(
  tx: TransactionSql,
  id: string,
  placement: ManagerOrderPlacement,
  context: RequestContext,
) {
  requireAbove(tx, context.principal, { kind: 'manager', id });
  if ((placement.before === undefined) === (placement.after === undefined))
    throw new PlannerError('validation', 'Choose exactly one of before or after');
  const anchor = current_manager_id(tx, (placement.before ?? placement.after)!);
  if (anchor === id)
    throw new PlannerError('validation', 'A Manager cannot move relative to itself');
  const ids = read_manager_order(tx).map((row) => row.id);
  for (const target of [id, anchor])
    if (!ids.includes(target))
      throw new PlannerError('not_found', 'manager not found', { id: target });
  const next = move_manager(ids, id, anchor, placement.after !== undefined);
  next.forEach((manager_id, position) => {
    tx.run('UPDATE managers SET sidebar_position=? WHERE id=? AND sidebar_position<>?', [
      position,
      manager_id,
      position,
    ]);
  });
  return { managers: read_manager_order(tx) };
}
