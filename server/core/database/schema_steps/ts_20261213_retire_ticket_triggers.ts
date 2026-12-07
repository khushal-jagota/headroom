/**
 * The triggers on Ticket tables retire. Every Ticket write goes through `apply()`, and its
 * observers keep the views those rows feed, in the same transaction (`tickets/core/apply.ts`).
 * The Worker setup that a settled start command ends closes through `apply()` too, so its trigger
 * on `executor_commands` goes with them.
 */
import type { SchemaStepBody } from './contracts.ts';

export const retire_ticket_triggers_step: SchemaStepBody = {
  revision: 'ts_20261213_retire_ticket_triggers',
  apply(tx) {
    for (const name of [
      // Assignment: `apply()` refuses a Ticket whose manager fields disagree.
      'tickets_assignment_insert',
      'tickets_assignment_update',
    ])
      tx.run(`DROP TRIGGER ${name}`);
  },
};
