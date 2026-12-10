/** The read-only readiness decision. Preserve first-refusal order. */
import type { ReadSql } from '../core/database/contracts.ts';
import type { Ticket } from '../tickets/contracts.ts';
import type { WorkflowDefinition } from '../worker_types/contracts.ts';
import {
  stage_definition,
  gating_field,
  stage_ownership_mode,
} from '../tickets/logic/rules/stages.ts';
import { read_machine } from '../machines/data.ts';
import { known_conversation_backend_key } from '../conversation/contracts.ts';
import { now_ms } from '../executor/clock.ts';
import * as locale_configuration from '../tickets/locale_configuration.ts';
import { turn_is_stopping } from '../needs/data.ts';
export const LAST_TURN_STOPPING = 'the last turn is still being stopped';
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
  if (ticket.step_attempt?.state === 'waiting')
    return 'the paired Stage opener already ran for this Stage entry';
  if (ticket.step_attempt?.state !== 'queued') return 'no Step Attempt is queued';
  if (gating_field(options.worker_type_definition, ticket.stage) === null) {
    return `the Stage ${ticket.stage} has no field for a worker to fill`;
  }
  // A command stage needs no model or backend: machine code runs it. One run per attempt: a run
  // waits until the stopped run reports. An agent stage does not wait for a stopped turn: the
  // conversation holds its opener until that turn ends.
  if (stage_ownership_mode(ticket.stage, options) === 'command') {
    if (turn_is_stopping(sql, ticket.id)) return LAST_TURN_STOPPING;
    return locale_configuration.machine_runs_commands(sql, ticket.machine_id)
      ? null
      : `the machine ${read_machine(sql, ticket.machine_id).name} needs an update before it runs commands`;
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
