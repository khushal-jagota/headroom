import {
  begin_recipient_lifecycle,
  finish_recipient_lifecycle,
} from '../message_delivery/data/lifecycles.ts';
import { apply } from './core/apply.ts';
import { release_admission_leases } from '../runtime/admission_locks.ts';
import { live_command_run } from '../command_runs/home.ts';
/**
 * Kill a Ticket's conversation and prove that it stopped, then report the restart through
 * `apply(worker_restarted)`. The core closes the old attempt whatever its state and queues a
 * fresh one. Only the mover starts it (incident #37).
 */
import { PlannerError, type Principal } from '../core/contracts.ts';
import { requireAbove } from '../core/authority/service.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { ConversationSystem } from '../conversation/contracts.ts';
import { now_ms } from '../executor/clock.ts';
import { read_machine } from '../machines/data.ts';
import * as conversation_start from '../runtime/conversation_start.ts';
import * as worker_step_readiness from '../runtime/worker_step_readiness.ts';
import * as tickets_data from './data/index.ts';
import * as step_attempts from './data/step_attempts.ts';
import * as locale_configuration from './locale_configuration.ts';
import { stage_ownership_mode } from './logic/rules/stages.ts';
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
  const ownership = stage_ownership_mode(ticket.stage, { worker_type_definition: ticket.workflow });
  if (
    ownership !== 'agent' &&
    ownership !== 'command' &&
    !step_attempts.has_undelivered_notes(sql, ticket_id)
  ) {
    throw new PlannerError('validation', 'only an agent or command Stage has a step to restart', {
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
  let step_queued = false;
  // Refuse before the lock: a Home setup holds that lock until its Worker runs.
  const current = database.read((sql) => require_restartable(sql, principal, ticket_id));
  // A command stage's restart runs the command again. The Worker's conversation stays, and the
  // mover stops a run that is still going before the next one starts.
  if (
    stage_ownership_mode(current.stage, { worker_type_definition: current.workflow }) === 'command'
  ) {
    const step_queued = database.write((tx) => {
      // A model or backend chosen with the restart is for the Worker's later agent stages.
      options.write_employee_configuration?.(tx, options.now());
      apply(tx, 'command_restarted', ticket_id, {
        killed_conversation_id: null,
        now: options.now(),
      });
      return step_attempts.read_open_attempt(tx, ticket_id)?.state === 'queued';
    });
    return database.read((sql) => ({
      ..._restart_result(sql, ticket_id, null, false, false, step_queued),
      reruns_command: true,
    }));
  }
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
          // Read in the restart's own write: the mover may take the step as soon as it commits.
          step_queued = step_attempts.read_open_attempt(sql, ticket_id)?.state === 'queued';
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
          step_attempts.has_undelivered_notes(sql, ticket_id),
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
        // The kill may have moved the attempt already: a stop leaves it waiting, and a lost
        // process queues a resume. The failure errors whichever attempt is open now.
        apply(
          sql,
          'step_failed',
          ticket_id,
          step_attempts.expected_open_attempt(sql, ticket_id),
          `Restart failed. Retry restart: ${error instanceof Error ? error.message : String(error)}`,
          options.now(),
        );
      });
      throw error;
    }
  });
  return database.read((sql) =>
    _restart_result(
      sql,
      ticket_id,
      killed_conversation_id,
      killed_conversation_looked_running,
      revision_restarted_in_fresh_conversation,
      step_queued,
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
    apply(
      sql,
      'step_failed',
      ticket_id,
      step_attempts.expected_open_attempt(sql, ticket_id),
      'Restart failed after the old Worker stopped. Retry restart before this Ticket can start again.',
      options.now,
    );
    if (options.killed_conversation_id !== null)
      apply(sql, 'conversation_link_cleared', ticket_id, {
        expected_conversation_id: options.killed_conversation_id,
        now: options.now,
      });
  } else
    apply(sql, 'worker_restarted', ticket_id, {
      killed_conversation_id: options.killed_conversation_id,
      now: options.now,
    });
  options.write_employee_configuration?.(sql, options.now);
}
/**
 * The restart's reply. `step_queued` says whether the restart queued a fresh step for the mover.
 * While that step still waits, `step_waits_for` names what holds it.
 */
export function _restart_result(
  sql: ReadSql,
  ticket_id: string,
  killed_conversation_id: string | null,
  killed_conversation_looked_running: boolean,
  revision_restarted_in_fresh_conversation: boolean,
  step_queued: boolean,
): Record<string, unknown> {
  const restarted = tickets_data.read_ticket(sql, ticket_id);
  const state = restarted.step_attempt?.state;
  let step_waits_for =
    state === 'queued'
      ? worker_step_readiness.worker_step_blocker(sql, restarted, {
          worker_type_definition: restarted.workflow,
        })
      : null;
  // A command restart marks the last run's turn as stopping. When that run already ended, the
  // mover clears the mark on its next pass, and nothing waits. A live run is the last run.
  if (
    step_waits_for === worker_step_readiness.LAST_TURN_STOPPING &&
    stage_ownership_mode(restarted.stage, { worker_type_definition: restarted.workflow }) ===
      'command'
  )
    step_waits_for =
      live_command_run(sql, ticket_id) === null ? null : 'the last run is still being stopped';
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
    step_queued,
    step_waits_for,
  };
}
