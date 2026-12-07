/**
 * The writers of a Ticket's Worker setup (`ticket_workspaces/worker_setup.ts` describes it). Each
 * runs through `apply()`, so the rail shows a setup the moment it opens or closes.
 */
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { WorkerSetupStep } from '../../ticket_workspaces/worker_setup.ts';
import { HOME_MACHINE_ID } from '../../execution_identity.ts';

/** Open the setup for this start, or move it to a later step. A new start replaces an older one. */
export function declare_worker_setup(
  tx: TransactionSql,
  ticket_id: string,
  setup: {
    conversation_id: string;
    machine_id: string;
    step: WorkerSetupStep;
    now: number;
  },
): void {
  tx.run(
    'INSERT INTO ticket_worker_setups (ticket_id,conversation_id,machine_id,step,began_at) VALUES(?,?,?,?,?) ' +
      'ON CONFLICT(ticket_id) DO UPDATE SET step=excluded.step,machine_id=excluded.machine_id,' +
      'began_at=CASE WHEN conversation_id=excluded.conversation_id THEN began_at ELSE excluded.began_at END,' +
      'conversation_id=excluded.conversation_id',
    [ticket_id, setup.conversation_id, setup.machine_id, setup.step, setup.now],
  );
}

/** Close the Ticket's setup for this conversation, if it is still open. */
export function close_worker_setup(
  tx: TransactionSql,
  ticket_id: string,
  o: { conversation_id: string; now: number },
): void {
  tx.run('DELETE FROM ticket_worker_setups WHERE ticket_id=? AND conversation_id=?', [
    ticket_id,
    o.conversation_id,
  ]);
}

export interface OpenWorkerSetup {
  readonly ticket_id: string;
  readonly conversation_id: string;
}

/** The setups of this conversation. Its start command settled, so they are over. */
export function worker_setups_of_conversation(
  sql: ReadSql,
  conversation_id: string,
): OpenWorkerSetup[] {
  return sql.all<OpenWorkerSetup>(
    'SELECT ticket_id,conversation_id FROM ticket_worker_setups WHERE conversation_id=? ORDER BY ticket_id',
    [conversation_id],
  );
}

/**
 * The setups that the direct path made inside an earlier server process, which is gone. Machine
 * code reports its own setups, and its start command settling closes them.
 */
export function orphaned_home_worker_setups(sql: ReadSql): OpenWorkerSetup[] {
  return sql.all<OpenWorkerSetup>(
    "SELECT ticket_id,conversation_id FROM ticket_worker_setups WHERE machine_id=? AND NOT EXISTS (SELECT 1 FROM executor_commands c WHERE c.conversation_id=ticket_worker_setups.conversation_id AND c.operation='start' AND c.state IN ('waiting','delivered')) ORDER BY ticket_id",
    [HOME_MACHINE_ID],
  );
}
