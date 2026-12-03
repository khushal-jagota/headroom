import {
  begin_recipient_lifecycle,
  finish_recipient_lifecycle,
} from '../message_delivery/data/lifecycles.ts';
import { release_admission_leases } from '../runtime/admission_locks.ts';
/** Kill a Ticket's conversation, unlink it, and start a fresh worker step. */
import { PlannerError, type Principal } from '../core/contracts.ts';
import { requireAbove } from '../core/authority/service.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { ConversationSystem } from '../conversation/contracts.ts';
import { now_ms } from '../executor/clock.ts';
import { read_machine } from '../machines/data.ts';
import { WorkerStepStartResult } from '../runtime/worker_step_readiness_loop.ts';
import * as conversation_start from '../runtime/conversation_start.ts';
import * as worker_step_readiness from '../runtime/worker_step_readiness.ts';
import * as tickets_data from './data/index.ts';
import { apply_worker_step_event } from './data/worker_step.ts';
import * as decision_messages from './decision_messages.ts';
import * as locale_configuration from './locale_configuration.ts';
import { stage_ownership_mode } from './logic/machine.ts';
import type { Ticket } from './contracts.ts';
import {
  read_worker_setup,
  still_setting_up,
  WORKER_SETUP_RESTART_REFUSAL_SECONDS,
} from '../ticket_workspaces/worker_setup.ts';
export function require_restartable(sql: ReadSql, principal: Principal, ticket_id: string): Ticket {
  requireAbove(sql, principal, { kind: 'ticket', id: ticket_id });
  const ticket = tickets_data.read_ticket(sql, ticket_id);
  // A Worker that is setting up is alive. A setup that has outlived the bound may be stuck,
  // so restart stays available as the way out.
  const setup = read_worker_setup(sql, ticket_id);
  if (setup !== null && now_ms() / 1000 - setup.began_at < WORKER_SETUP_RESTART_REFUSAL_SECONDS)
    throw new PlannerError('validation', still_setting_up(setup), {
      ticket_id,
      worker_setup: setup,
    });
  if (
    stage_ownership_mode(ticket.stage, { worker_type_definition: ticket.workflow }) !== 'worker' &&
    !decision_messages.has_note_without_outcome(sql, ticket_id)
  ) {
    throw new PlannerError('validation', 'only a Worker-owned Stage has a worker step to restart', {
      ticket_id,
      stage: ticket.stage,
    });
  }
  if (!locale_configuration.machine_is_present(sql, now_ms(), ticket.machine_id)) {
    const destination = read_machine(sql, ticket.machine_id);
    throw new PlannerError(
      'validation',
      `Waiting for ${destination.name}: restart this Ticket once it is back`,
      {
        ticket_id,
      },
    );
  }
  return ticket;
}
interface RestartOptions {
  start_worker_step: () => Promise<WorkerStepStartResult>;
  now: () => number;
  write_employee_configuration?: ((sql: TransactionSql, now: number) => void) | null;
}
export async function restart_worker(
  conversations: ConversationSystem,
  database: Database,
  principal: Principal,
  ticket_id: string,
  options: RestartOptions,
): Promise<Record<string, unknown>> {
  let killed_conversation_id: string | null = null;
  let killed_conversation_looked_running = false;
  let revision_restarted_in_fresh_conversation = false;
  // Refuse before the lock: a Home setup holds that lock until its Worker runs.
  database.read((sql) => require_restartable(sql, principal, ticket_id));
  await conversation_start.run_recipient_lifecycle(`ticket:${ticket_id}`, async () => {
    const ticket = database.read((sql) => {
      const current = require_restartable(sql, principal, ticket_id);
      const refusal = conversation_start.configured_ticket_execution_refusal(
        database,
        sql,
        current,
      );
      if (refusal !== null) throw refusal;
      return current;
    });
    const target = { kind: 'ticket' as const, id: ticket_id };
    const generation = database.write((tx) => begin_recipient_lifecycle(tx, target));
    release_admission_leases();
    killed_conversation_id = ticket.conversation_id;
    const finish: Parameters<ConversationSystem['kill_for_restart']>[2] = async (check_cleanup) => {
      let cleanup_checked = check_cleanup === null;
      try {
        database.write((sql) => {
          check_cleanup?.(sql);
          cleanup_checked = true;
          finish_recipient_lifecycle(sql, target, generation);
          _unlink_give_back_the_claim_and_write_configuration(sql, ticket_id, {
            killed_conversation_id,
            write_employee_configuration: options.write_employee_configuration,
            now: options.now(),
          });
        });
      } catch (error) {
        if (killed_conversation_id !== null && cleanup_checked) {
          try {
            database.write((sql) => {
              check_cleanup?.(sql);
              finish_recipient_lifecycle(sql, target, generation);
              _unlink_give_back_the_claim_and_write_configuration(sql, ticket_id, {
                killed_conversation_id,
                now: options.now(),
                recover_after_failure: false,
              });
            });
          } catch (cleanup) {
            console.error(
              'Could not release retired Worker ownership after restart failure',
              cleanup,
            );
          }
        }
        throw error;
      }
    };
    try {
      if (killed_conversation_id !== null) {
        revision_restarted_in_fresh_conversation = database.read((sql) =>
          decision_messages.has_undelivered(sql, ticket_id),
        );
        killed_conversation_looked_running = await conversations.is_running(killed_conversation_id);
        await conversations.kill_for_restart(killed_conversation_id, ticket_id, finish);
      } else {
        await finish(null);
      }
    } catch (error) {
      // A failed restart must not close message admission indefinitely. Keep the
      // old source and an errored claim so cleanup still gates its replacement.
      database.write((sql) => {
        finish_recipient_lifecycle(sql, target, generation);
        apply_worker_step_event(
          sql,
          ticket_id,
          {
            kind: 'failed',
            expected: {
              claim: ticket.worker_step_claim,
              revision: ticket.worker_step_claim_revision,
            },
            reason: `Restart failed. Retry restart: ${error instanceof Error ? error.message : String(error)}`,
          },
          options.now(),
        );
      });
      throw error;
    }
  });
  // Starting obtains fresh ownership after the link mutation is complete.
  let start_result = await options.start_worker_step();
  // The readiness loop can take the step first. Then this start finds nothing to do.
  const linked_id = database.read((sql) =>
    tickets_data.read_ticket(sql, ticket_id),
  ).conversation_id;
  if (
    !start_result.started &&
    start_result.delivery_fate === null &&
    linked_id !== null &&
    (await conversations.is_running(linked_id))
  )
    start_result = new WorkerStepStartResult({ started: true, delivery_fate: 'started' });
  return database.read((sql) =>
    _restart_result(
      sql,
      ticket_id,
      start_result,
      killed_conversation_id,
      killed_conversation_looked_running,
      revision_restarted_in_fresh_conversation,
    ),
  );
}
export function _unlink_give_back_the_claim_and_write_configuration(
  sql: TransactionSql,
  ticket_id: string,
  options: {
    killed_conversation_id: string | null;
    write_employee_configuration?: ((sql: TransactionSql, now: number) => void) | null;
    now: number;
    recover_after_failure?: boolean;
  },
): void {
  const ticket = tickets_data.read_ticket(sql, ticket_id);
  if (
    options.recover_after_failure === false &&
    ticket.conversation_id !== options.killed_conversation_id
  )
    return;
  if (options.recover_after_failure === false) {
    apply_worker_step_event(
      sql,
      ticket_id,
      {
        kind: 'failed',
        expected: { claim: ticket.worker_step_claim, revision: ticket.worker_step_claim_revision },
        reason:
          'Restart failed after the old Worker stopped. Retry restart before this Ticket can start again.',
      },
      options.now,
    );
  } else apply_worker_step_event(sql, ticket_id, { kind: 'released_for_restart' }, options.now);
  if (options.killed_conversation_id !== null) {
    tickets_data.clear_ticket_conversation_link(sql, ticket_id, {
      expected_conversation_id: options.killed_conversation_id,
      now: options.now,
    });
  }
  if (options.recover_after_failure !== false)
    decision_messages.rearm_after_restart(sql, ticket_id);
  options.write_employee_configuration?.(sql, options.now);
}
export function _restart_result(
  sql: ReadSql,
  ticket_id: string,
  start_result: WorkerStepStartResult,
  killed_conversation_id: string | null,
  killed_conversation_looked_running: boolean,
  revision_restarted_in_fresh_conversation: boolean,
): Record<string, unknown> {
  const restarted = tickets_data.read_ticket(sql, ticket_id);
  const found_nothing_to_do = !start_result.started && start_result.delivery_fate === null;
  // Another start holds the step in a new conversation, and its turn does not run yet.
  const start_under_way =
    found_nothing_to_do &&
    restarted.conversation_id !== null &&
    restarted.worker_step_claim === 'out';
  return {
    ticket_id,
    killed_conversation_id,
    killed_conversation_looked_running,
    revision_restarted_in_fresh_conversation,
    employee_configuration: {
      employee_backend: restarted.employee_backend,
      employee_launch_model: restarted.employee_launch_model,
      employee_launch_reasoning_effort: restarted.employee_launch_reasoning_effort,
    },
    ticket_status: restarted.ticket_status,
    conversation_id: restarted.conversation_id,
    started: start_result.started,
    delivery_fate: start_result.delivery_fate,
    start_under_way,
    not_started_because:
      found_nothing_to_do && !start_under_way
        ? worker_step_readiness.worker_step_blocker(sql, restarted, {
            worker_type_definition: restarted.workflow,
          })
        : null,
  };
}
