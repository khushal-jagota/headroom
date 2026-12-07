/** Where a Worker setup ends without a Ticket decision: its start settled, or its process is gone. */
import type { TransactionSql } from '../../core/database/contracts.ts';
import {
  orphaned_home_worker_setups,
  worker_setups_of_conversation,
  type OpenWorkerSetup,
} from '../data/worker_setups.ts';
import { apply } from './apply.ts';

function close(tx: TransactionSql, setups: readonly OpenWorkerSetup[], now: number): void {
  for (const setup of setups)
    apply(tx, 'worker_setup_closed', setup.ticket_id, {
      conversation_id: setup.conversation_id,
      now,
    });
}

/** The start command of this conversation settled, so its setup is over. */
export function close_settled_worker_setups(
  tx: TransactionSql,
  conversation_id: string,
  now: number,
): void {
  close(tx, worker_setups_of_conversation(tx, conversation_id), now);
}

/** A Home setup ran inside the previous server process, which is gone. */
export function close_orphaned_home_worker_setups(tx: TransactionSql, now: number): void {
  close(tx, orphaned_home_worker_setups(tx), now);
}
