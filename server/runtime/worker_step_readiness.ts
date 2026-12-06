/** The read-only readiness decision. Preserve first-refusal order. */
import type { ReadSql } from '../core/database/contracts.ts';
import type { Ticket } from '../tickets/contracts.ts';
import type { WorkflowDefinition } from '../worker_types/contracts.ts';
import { stage_definition, gating_field } from '../tickets/logic/rules/stages.ts';
import { known_conversation_backend_key } from '../conversation/contracts.ts';
import { now_ms } from '../executor/clock.ts';
import * as locale_configuration from '../tickets/locale_configuration.ts';
import { has_note_without_outcome } from '../tickets/data/decision_messages.ts';
export function worker_step_blocker(
  sql: ReadSql,
  ticket: Ticket,
  options: {
    worker_type_definition: WorkflowDefinition;
  },
): string | null {
  if (ticket.is_backlogged) return 'the Ticket is backlogged';
  if (!locale_configuration.can_execute_machine(ticket.machine_id, sql)) {
    return locale_configuration.machine_unavailable_reason(ticket.machine_id, sql);
  }
  if (!locale_configuration.machine_is_present(sql, now_ms(), ticket.machine_id)) {
    return locale_configuration.machine_unavailable_reason(ticket.machine_id, sql);
  }
  if (stage_definition(options.worker_type_definition, ticket.stage).is_terminal) {
    return `the Stage ${ticket.stage} is terminal`;
  }
  if (ticket.ticket_status !== 'empty') {
    return `the Ticket is at ${ticket.ticket_status}, so no worker step is due`;
  }
  if (has_note_without_outcome(sql, ticket.id)) return 'decision feedback delivery is unresolved';
  if (ticket.step_attempt?.state === 'waiting')
    return 'the user-owned Stage opener already ran for this Stage entry';
  if (ticket.step_attempt?.state !== 'queued') return 'no Step Attempt is queued';
  if (gating_field(options.worker_type_definition, ticket.stage) === null) {
    return `the Stage ${ticket.stage} has no field for a worker to fill`;
  }
  const model = ticket.employee_launch_model;
  const backend = ticket.employee_backend;
  if (model === null) return 'the Ticket has no saved model';
  if (known_conversation_backend_key(backend) === undefined)
    return `the backend ${backend} is not available in this build`;
  const row = sql.get<{
    enabled: number;
  }>('SELECT enabled FROM backend_model_enablement WHERE backend_key=? AND model_id=?', [
    backend,
    model,
  ]);
  if (row && !row.enabled) return `the model ${model} is disabled`;
  return null;
}
export function is_ready_for_worker_step(
  sql: ReadSql,
  ticket: Ticket,
  options: {
    worker_type_definition: WorkflowDefinition;
  },
): boolean {
  return worker_step_blocker(sql, ticket, options) === null;
}
