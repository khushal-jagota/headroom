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
      // The Ticket workspace: its cleanup clock and field revisions.
      'ticket_workspace_delete',
      'ticket_workspace_fields_insert',
      'ticket_workspace_fields_update',
      'ticket_workspace_insert',
      'ticket_workspace_stage',
      // Conversation history and Signal sources: the conversations a Ticket has.
      'history_ticket_delete',
      'history_ticket_insert',
      'signal_source_ticket_conversations_delete',
      'signal_source_ticket_conversations_insert',
      'signal_source_ticket_conversations_update',
      'signal_source_tickets_delete',
      'signal_source_tickets_insert',
      'signal_source_tickets_update',
      // Artifact links: the fields whose links must be read again.
      'artifact_links_deleted_fields',
      'artifact_links_insert',
      'artifact_links_update',
      // Navigation: the Ticket, its parent's totals, its blockers, setup and conversations.
      'navigation_ticket_blocks_delete',
      'navigation_ticket_blocks_insert',
      'navigation_ticket_blocks_update',
      'navigation_ticket_conversations_delete',
      'navigation_ticket_conversations_insert',
      'navigation_ticket_conversations_update',
      'navigation_ticket_worker_setups_delete',
      'navigation_ticket_worker_setups_insert',
      'navigation_ticket_worker_setups_update',
      'navigation_tickets_delete',
      'navigation_tickets_insert',
      'navigation_tickets_update',
      // Resource versions: the revision an open Ticket workspace reads. A blocker change moves
      // the blocked Ticket's own revision now, so the separate blockers revision goes.
      'resource_workspace_blockers_delete',
      'resource_workspace_blockers_insert',
      'resource_workspace_blockers_update',
      'resource_workspace_ticket_delete',
      'resource_workspace_ticket_insert',
      'resource_workspace_ticket_update',
      // A settled start command's Worker setup closes through apply().
      'ticket_worker_setups_start_settled',
    ])
      tx.run(`DROP TRIGGER ${name}`);
    tx.run("DELETE FROM resource_source_versions WHERE source_kind='workspace-blockers'");
  },
};
