/**
 * The start of a command stage's step, and the home's receiver for its result.
 *
 * The mover calls the start for each ready command stage, in place of a Worker opener. A command
 * never runs while the Worker is in a turn, and a Ticket has one open attempt, so no opener goes
 * out while the command runs. One guarded write makes the queued attempt active, as for an agent
 * stage. The run request then goes into the machine's mailbox, and the attempt is marked sent in
 * that same write, so a home restart never sends one attempt's run twice. A run that could not be
 * placed leaves the step due again.
 *
 * The receiver takes each result by its attempt and hands it to the core through `apply()`.
 */
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { ConversationSystem } from '../conversation/contracts.ts';
import type {
  CommandRunReceiver,
  CommandRunRequest,
  CommandRunStopRequest,
} from '../command_runs/contracts.ts';
import { apply } from '../tickets/core/apply.ts';
import * as tickets_data from '../tickets/data/index.ts';
import * as step_attempts from '../tickets/data/step_attempts.ts';
import { stage_definition } from '../tickets/logic/rules/stages.ts';
import type { Ticket } from '../tickets/contracts.ts';
import { step_opener_key } from '../needs/logic/derive.ts';
import { turn_stopped } from '../needs/data.ts';
import type { JsonObject } from '../executor/wire.generated.ts';
import { read_ticket_workspace_repository } from '../ticket_workspaces/repository.ts';
import { automatic_ticket_admitted } from './automatic_work.ts';
import * as conversation_start from './conversation_start.ts';
import * as worker_step_readiness from './worker_step_readiness.ts';

/** How the home reaches a Ticket's machine with a run. The executor registry is the real one. */
export interface CommandRunTransport {
  send_command_run(
    machine_id: string,
    request: CommandRunRequest,
    options?: { in_transaction?: (tx: TransactionSql) => void },
  ): Promise<void>;
  stop_command_run(machine_id: string, request: CommandRunStopRequest): Promise<void>;
}

export interface CommandStepStartOptions {
  automatic_tickets_created_after?: number;
  signal?: AbortSignal;
  connect_database: () => Database;
  conversation_system: ConversationSystem;
  now: () => number;
  command_runs?: CommandRunTransport | null;
}

/** The current stage of the Ticket is a command stage. */
export function is_command_stage(ticket: Ticket): boolean {
  return stage_definition(ticket.workflow, ticket.stage).ownership_mode === 'command';
}

/**
 * The context the home gives a command: the Ticket and stage, the accepted field values, the
 * attempt, its deadline and the notes of the decision that opened it. The Ticket part names the
 * branch its checkout started from and its Worker's backend. Machine code adds its own
 * paths. It never holds a secret value: only the names the stage declares.
 */
export function command_run_context(
  sql: ReadSql,
  ticket: Ticket,
  attempt_id: number,
  now: number,
): JsonObject {
  const stage = stage_definition(ticket.workflow, ticket.stage);
  const command = stage.command!;
  const repository = read_ticket_workspace_repository(sql, ticket.id);
  return {
    ticket: {
      id: ticket.id,
      title: ticket.title,
      starting_branch: ticket.starting_branch,
      // The branch the checkout started from: the starting branch, else the project's default.
      base_branch: repository.starting_branch ?? repository.default_branch ?? null,
      worker_backend: ticket.employee_backend,
    },
    stage: { id: stage.id, label: stage.label, field: stage.gating_field },
    accepted_fields: Object.fromEntries(
      Object.entries(ticket.field_values).filter(([field]) => ticket.field_approvals[field]),
    ),
    attempt_id: String(attempt_id),
    deadline: new Date((now + command.time_limit_seconds) * 1000).toISOString(),
    decision_notes: step_attempts.decision_notes(sql, attempt_id).map((note) => note.text),
    secret_names: [...command.secret_names],
  };
}

export async function start_ready_command_step(
  ticket_id: string,
  options: CommandStepStartOptions,
): Promise<boolean> {
  const transport = options.command_runs;
  if (!transport) return false;
  return options.conversation_system.write_admission.lease('save', async (admitted) => {
    if (!admitted) return false;
    const database = options.connect_database();
    if (
      !database.read((sql) =>
        automatic_ticket_admitted(sql, ticket_id, options.automatic_tickets_created_after),
      )
    )
      return false;
    return conversation_start.conversation_link_lock(`ticket:${ticket_id}`).run(async () => {
      const ticket = database.read((sql) => tickets_data.read_ticket(sql, ticket_id));
      // The command and the Worker never use the checkout at the same time. The turn's end
      // wakes the mover again.
      if (
        ticket.conversation_id !== null &&
        (await options.conversation_system.is_running(ticket.conversation_id))
      )
        return false;
      const now = options.now();
      const started = database.write((tx) =>
        apply(tx, 'start_step', ticket_id, {
          readiness_check: worker_step_readiness.is_ready_for_worker_step,
          now,
        }),
      );
      if (started === null) return false;
      const { attempt_id } = started;
      const claimed = started.ticket;
      const request: CommandRunRequest = database.read((sql) => ({
        attempt_id: String(attempt_id),
        ticket_id,
        command_text: stage_definition(claimed.workflow, claimed.stage).command!.text,
        time_limit_seconds: stage_definition(claimed.workflow, claimed.stage).command!
          .time_limit_seconds,
        context: command_run_context(sql, claimed, attempt_id, now),
        workspace_repository: read_ticket_workspace_repository(sql, ticket_id),
      }));
      try {
        await transport.send_command_run(claimed.machine_id, request, {
          in_transaction: (tx) => apply(tx, 'opener_dispatched', attempt_id, now),
        });
        return true;
      } catch (error) {
        console.error(`command run could not be sent (ticket=${ticket_id})`, error);
        database.write((tx) => apply(tx, 'opener_not_sent', attempt_id, options.now()));
        return false;
      }
    }, options.signal);
  });
}

/**
 * The home's one receiver of run results. A result also ends a stop that waits for its run, so
 * the next step can start.
 */
export function command_run_receiver(now: () => number): CommandRunReceiver {
  return (tx, result) => {
    const attempt_id = Number(result.attempt_id);
    if (!Number.isSafeInteger(attempt_id)) return;
    apply(tx, 'command_run_ended', attempt_id, result, now());
    turn_stopped(tx, step_opener_key(result.ticket_id, attempt_id));
  };
}
