import { PlannerError, legacyActor } from '../contracts.ts';
import type { Principal } from '../contracts.ts';
import type { ReadSql as AuthoritySql } from '../database/index.ts';
import { standsAbove, type Target } from './logic.ts';
export type { AuthoritySql, Target };

export function supervisor(sql: AuthoritySql, id: string): string | null {
  return (
    sql.get<{ manager_id: string }>(
      "SELECT manager_id FROM tickets WHERE id=? AND manager_kind='manager'",
      [id],
    )?.manager_id ?? null
  );
}
export function refuse(caller: Principal, target: Target): never {
  const subject =
    target.kind === 'work' ? target.owner : target.kind === 'author' ? target.author : target;
  throw new PlannerError(
    'agent_forbidden',
    'this principal does not stand above what it asked to act on',
    {
      actor: legacyActor(caller),
      principal_kind: caller.kind,
      principal_id: caller.id,
      target_kind: subject.kind,
      target_id: subject.id,
      target_fields: [],
    },
  );
}
export function isAbove(sql: AuthoritySql, caller: Principal, target: Target): boolean {
  return standsAbove(caller, target, (id) => supervisor(sql, id));
}
export function requireAbove(sql: AuthoritySql, caller: Principal, target: Target): void {
  if (!isAbove(sql, caller, target)) refuse(caller, target);
}
