import { recipient_lifecycle } from '../message_delivery/data/lifecycles.ts';
import { is_shutdown_business_cancellation } from '../conversation/shutdown.ts';
import { ensure_workspace_activity } from '../ticket_workspaces/data.ts';
import { manual_start_exempt } from '../conversation/start_admission/index.ts';
/** Explicit per-Ticket start path. Polling and scheduling remain in Unit 9. */
import {
  ConversationStartAborted,
  conversation_operation_scope,
  observe_conversation_operation,
} from './abort.ts';
import { observe_shutdown } from '../conversation/shutdown.ts';
import { automatic_ticket_admitted } from './automatic_work.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import {
  PromptDeliveryStarted,
  PromptDeliveryQueued,
  PromptDeliveryInjected,
  PromptDeliveryRefused,
  PromptDeliverySuppressed,
  PromptDeliveryUncertain,
  type PromptDeliveryFate,
  type ConversationSystem,
} from '../conversation/contracts.ts';
import { text_message_content, type MessagePiece } from '../conversation/message_content.ts';
import { MAX_CONVERSATION_IMAGE_BYTES } from '../conversation/file_validation.ts';
import type { CheckedVideoUpload } from '../conversation/video_uploads/contracts.ts';
import { decision_attachment_admission } from './decision_attachment_admission.ts';
import {
  conversation_message_content,
  inline_image_budget,
  type SentPiece,
} from '../conversation/http.ts';
import type { ConversationMessageFiles } from '../conversation/message_files.ts';
import type { VideoUploadService } from '../conversation/video_uploads/service.ts';
import type { WorkerTypeRegistry } from '../worker_types/registry.ts';
import * as tickets_data from '../tickets/data/index.ts';
import * as worker_step from '../tickets/data/worker_step.ts';
import * as conversation_start from './conversation_start.ts';
import * as worker_memory from './worker_memory.ts';
import * as worker_step_readiness from './worker_step_readiness.ts';
import {
  compose_worker_step_prompt,
  mid_step_memory_loss_prompt,
  step_continue_prompt,
} from './logic/worker_step_prompt.ts';
import { published_attention } from '../conversation/publication/persistence.ts';
import { recipient_outcome } from '../message_delivery/data/recipient_deliveries.ts';
import { blocked_ticket_ids } from '../core/ticket_blocks.ts';
import { gating_field } from '../tickets/logic/machine.ts';
export const LOOP_SENDER_LABEL = 'loop';
export type WorkerStepDeliveryFate =
  'started' | 'queued' | 'injected' | 'refused' | 'uncertain' | 'suppressed';
export class WorkerStepStartResult {
  readonly started: boolean;
  readonly delivery_fate: WorkerStepDeliveryFate | null;
  constructor(options: { started: boolean; delivery_fate?: WorkerStepDeliveryFate | null }) {
    this.started = options.started;
    this.delivery_fate = options.delivery_fate ?? null;
    if (this.started !== ['started', 'queued', 'injected'].includes(this.delivery_fate ?? '')) {
      throw new Error('started must match the delivery fate');
    }
  }
  static from_delivery_fate(fate: PromptDeliveryFate): WorkerStepStartResult {
    if (fate instanceof PromptDeliveryStarted)
      return new WorkerStepStartResult({ started: true, delivery_fate: 'started' });
    if (fate instanceof PromptDeliveryQueued)
      return new WorkerStepStartResult({ started: true, delivery_fate: 'queued' });
    if (fate instanceof PromptDeliveryInjected)
      return new WorkerStepStartResult({ started: true, delivery_fate: 'injected' });
    if (fate instanceof PromptDeliveryRefused)
      return new WorkerStepStartResult({ started: false, delivery_fate: 'refused' });
    if (fate instanceof PromptDeliverySuppressed)
      return new WorkerStepStartResult({ started: false, delivery_fate: 'suppressed' });
    if (fate instanceof PromptDeliveryUncertain)
      return new WorkerStepStartResult({ started: false, delivery_fate: 'uncertain' });
    throw new Error('unknown delivery fate');
  }
}
export interface WorkerStepStartOptions {
  automatic_tickets_created_after?: number;
  signal?: AbortSignal;
  connect_database: () => Database;
  conversation_system: ConversationSystem;
  worker_type_registry: WorkerTypeRegistry;
  now: () => number;
  /** Keeps the pictures and files that travel with a decision. */
  message_files?: ConversationMessageFiles;
  /** The existing upload owner pins and adopts files from accepted decisions. */
  upload_service?: VideoUploadService;
}
/** The pictures and files a saved decision command carries. */
function decision_attachments(command_json: string | null): SentPiece[] {
  if (command_json === null) return [];
  const command = JSON.parse(command_json) as { attachments?: SentPiece[] };
  return command.attachments ?? [];
}
/** A delivery fate as the step owner reads it. */
function opener_outcome(fate: PromptDeliveryFate): worker_step.StepOpenerOutcome {
  if (fate instanceof PromptDeliveryRefused)
    return { kind: 'refused', reason: fate.refusal_reason };
  if (fate instanceof PromptDeliverySuppressed)
    return { kind: 'discarded', reason: fate.reason ?? null };
  if (fate instanceof PromptDeliveryUncertain) return { kind: 'uncertain' };
  return { kind: 'accepted' };
}
export async function start_ready_worker_step(
  ticket_id: string,
  options: WorkerStepStartOptions,
): Promise<WorkerStepStartResult> {
  return options.conversation_system.write_admission.lease('save', async (admitted) => {
    if (!admitted) return new WorkerStepStartResult({ started: false });
    if (
      !options
        .connect_database()
        .read((sql) =>
          automatic_ticket_admitted(sql, ticket_id, options.automatic_tickets_created_after),
        )
    )
      return new WorkerStepStartResult({ started: false });
    return _admitted_start_ready_worker_step(ticket_id, options);
  });
}
async function _admitted_start_ready_worker_step(
  ticket_id: string,
  options: WorkerStepStartOptions,
): Promise<WorkerStepStartResult> {
  // The connection capability is borrowed. Its application owner closes it.
  const database = options.connect_database();
  const system = options.conversation_system;
  const starts = manual_start_exempt() ? undefined : system.start_admission;
  let automatic_identity: string | null = null;
  let automatic_sent = false;
  try {
    return await conversation_start.conversation_link_lock(`ticket:${ticket_id}`).run(async () => {
      const ticket = database.read((sql) => tickets_data.read_ticket(sql, ticket_id));
      if (
        database.read((sql) => recipient_lifecycle(sql, { kind: 'ticket', id: ticket_id }).retiring)
      )
        return new WorkerStepStartResult({ started: false });
      let conversation_id = ticket.conversation_id;
      const conversation_is_running =
        conversation_id !== null &&
        (await observe_conversation_operation(
          () => system.is_running(conversation_id!),
          options.signal,
        ));
      // A step opener never waits behind a running turn: it would arrive stale, after the
      // Worker has moved on. The turn's end wakes the loop again.
      if (conversation_is_running) {
        starts?.finish_unbound(`worker-preparation:${ticket.id}`);
        return new WorkerStepStartResult({ started: false });
      }
      if (
        database.read((sql) =>
          conversation_start.configured_ticket_execution_refusal(database, sql, ticket),
        ) !== null
      ) {
        starts?.finish_unbound(`worker-preparation:${ticket.id}`);
        return new WorkerStepStartResult({ started: false });
      }
      if (
        !database.read((sql) =>
          worker_step_readiness.is_ready_for_worker_step(sql, ticket, {
            worker_type_definition: ticket.workflow,
          }),
        )
      )
        return new WorkerStepStartResult({ started: false });
      if (starts) {
        automatic_identity = `worker-preparation:${ticket.id}`;
        if (
          !starts.try_start({
            identity: automatic_identity,
            work_class: 'worker',
            destination: ticket.machine_id,
          })
        ) {
          automatic_identity = null;
          return new WorkerStepStartResult({ started: false });
        }
      }
      const claimed = database.write((sql) =>
        tickets_data.claim_ticket_for_worker_step(sql, ticket_id, {
          readiness_check: worker_step_readiness.is_ready_for_worker_step,
          now: options.now(),
        }),
      );
      if (claimed === null) return new WorkerStepStartResult({ started: false });
      const taken_claim_revision = claimed.worker_step_claim_revision;
      const paired_opener = database.read(
        (sql) =>
          sql.get('SELECT 1 FROM ticket_paired_stage_openers WHERE ticket_id=? AND stage=?', [
            ticket_id,
            claimed.stage,
          ]) !== undefined,
      );
      const sender_message_id = worker_memory.worker_step_message_id_for_claim(
        ticket.id,
        taken_claim_revision,
      );
      let dispatch_admitted = true;
      if (starts && automatic_identity !== null) {
        dispatch_admitted = starts.transfer(automatic_identity, {
          identity: sender_message_id,
          work_class: 'worker',
          destination: claimed.machine_id,
        });
        automatic_identity = sender_message_id;
      }
      const step_event = (event: worker_step.WorkerStepEvent) =>
        database.write((sql) =>
          worker_step.apply_worker_step_event(sql, ticket_id, event, options.now()),
        );
      if (!dispatch_admitted) {
        step_event({ kind: 'opener_not_sent', claim_revision: taken_claim_revision });
        return new WorkerStepStartResult({ started: false });
      }
      let fate: PromptDeliveryFate;
      let admitted = false;
      let prepared_feedback: readonly { decision_id: string }[] = [];
      const feedback_identity_prefix = `${sender_message_id}|decision|`;
      const upload_checks: CheckedVideoUpload[] = [];
      const inline_budget = { remaining: MAX_CONVERSATION_IMAGE_BYTES };
      try {
        const prompt = database.read((sql) => {
          const current_ticket = tickets_data.read_ticket(sql, ticket_id);
          return compose_worker_step_prompt(current_ticket, {
            worker_type_definition: claimed.workflow,
          });
        });
        database.write((sql) => {
          ensure_workspace_activity(sql, ticket_id, options.now());
        });
        const delivered = await conversation_start.send_to_ticket_conversation(
          system,
          database,
          ticket_id,
          async (sending_into) => {
            const feedback = database.read((sql) => {
              const rows = sql.all<{
                decision_id: string;
                model_text: string;
                command_json: string | null;
              }>(
                "SELECT m.decision_id,m.model_text,o.command_json FROM ticket_decision_messages m LEFT JOIN ticket_decision_operations o ON o.operation_id=m.decision_id AND o.ticket_id=m.ticket_id WHERE m.ticket_id=? AND m.travel_state='waiting' ORDER BY m.created_at,m.rowid",
                [ticket_id],
              );
              return rows;
            });
            prepared_feedback = feedback;
            inline_budget.remaining = inline_image_budget(
              feedback.flatMap((row) => decision_attachments(row.command_json)),
            ).remaining;
            const text = text_message_content(
              [...feedback.map((row) => row.model_text), prompt.model_text].join('\n\n'),
            );
            // Pictures and files that came with a decision go after the words, in the order sent.
            const attachments: MessagePiece[] = [];
            for (const row of feedback) {
              const sent = decision_attachments(row.command_json);
              if (sent.length === 0) continue;
              if (options.message_files === undefined)
                throw new Error('decision attachments need the conversation file service');
              attachments.push(
                ...(await conversation_message_content(options.message_files, sending_into, sent, {
                  sender_message_id: feedback_identity_prefix + row.decision_id,
                  video_admission: decision_attachment_admission(
                    options.upload_service,
                    ticket_id,
                    row.decision_id,
                    sent,
                    upload_checks,
                    inline_budget,
                  ),
                })),
              );
            }
            return [...text, ...attachments];
          },
          {
            conversation_id: claimed.conversation_id,
            created_conversation_id: conversation_start.new_conversation_id(),
            sender_label: LOOP_SENDER_LABEL,
            mode: 'queue',
            sender_message_id,
            recording_receipt: {
              sender_id: '',
              submission_id: sender_message_id,
              in_admission: (tx, sending_into) => {
                tickets_data.mark_worker_step_dispatch_started(tx, ticket_id, taken_claim_revision);
                for (const row of prepared_feedback) {
                  tx.run(
                    "UPDATE ticket_decision_messages SET travel_state='sent',conversation_id=?,sender_message_id=? WHERE decision_id=? AND travel_state='waiting'",
                    [sending_into, feedback_identity_prefix + row.decision_id, row.decision_id],
                  );
                }
              },
              admitted: () => {
                admitted = true;
              },
            },
            worker_type_registry: options.worker_type_registry,
            retain_definite_start_refusal: !paired_opener,
            workspace_activity_recorded: true,
            now: options.now(),
            signal: options.signal,
          },
        );
        conversation_id = delivered.conversation_id;
        fate = delivered.fate;
        for (const checked of upload_checks) {
          if (fate instanceof PromptDeliveryRefused || fate instanceof PromptDeliverySuppressed)
            options.upload_service!.retain_for_retry(checked);
          else
            options.upload_service!.finish(
              checked,
              fate instanceof PromptDeliveryUncertain ? 'uncertain' : 'accepted',
            );
        }
        automatic_sent = true;
      } catch (error) {
        for (const checked of upload_checks) options.upload_service!.finish(checked, 'uncertain');
        if (error instanceof ConversationStartAborted || is_shutdown_business_cancellation(error))
          throw error;
        console.error(
          `worker step could not be started (ticket=${ticket_id} conversation=${conversation_id})`,
          error,
        );
        // Once admitted, the recipient ledger owns the opener and settles its outcome, which
        // reaches the step owner from there. Before admission, nothing was sent.
        if (!admitted)
          step_event({ kind: 'opener_not_sent', claim_revision: taken_claim_revision });
        return new WorkerStepStartResult({ started: false });
      }
      if (starts && automatic_identity !== null) {
        if (fate instanceof PromptDeliveryRefused || fate instanceof PromptDeliverySuppressed)
          starts.finish(automatic_identity);
        else if (fate instanceof PromptDeliveryUncertain) starts.uncertain(automatic_identity);
      }
      if (fate instanceof PromptDeliveryRefused)
        console.error(
          `worker step send was refused (ticket=${ticket_id} conversation=${conversation_id} reason=${fate.refusal_reason})`,
        );
      if (fate instanceof PromptDeliveryUncertain)
        console.error(
          `worker step delivery was uncertain (ticket=${ticket_id} conversation=${conversation_id})`,
        );
      step_event({
        kind: 'opener',
        claim_revision: taken_claim_revision,
        outcome: opener_outcome(fate),
      });
      return WorkerStepStartResult.from_delivery_fate(fate);
    }, options.signal);
  } finally {
    if (starts && automatic_identity !== null && !automatic_sent)
      starts.finish_unbound(automatic_identity);
  }
}

export async function tell_a_worker_it_lost_its_memory(
  ticket_id: string,
  options: WorkerStepStartOptions,
): Promise<boolean> {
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
      const conversation_id = ticket.conversation_id;
      if (
        conversation_id === null ||
        !database.read((sql) => worker_memory.ticket_needs_memory_notice(sql, ticket_id))
      )
        return false;
      if (
        worker_memory.an_answer_is_already_waiting(
          await observe_conversation_operation(
            () => options.conversation_system.sender_message_ids_awaiting_outcome(conversation_id),
            options.signal,
          ),
        )
      )
        return false;
      try {
        if (!database.read((sql) => worker_memory.ticket_needs_memory_notice(sql, ticket_id)))
          return false;
        const delivered = await conversation_start.send_to_ticket_conversation(
          options.conversation_system,
          database,
          ticket_id,
          text_message_content(mid_step_memory_loss_prompt(ticket)),
          {
            conversation_id,
            sender_label: LOOP_SENDER_LABEL,
            mode: 'steer',
            sender_message_id: worker_memory.new_memory_notice_message_id(),
            worker_type_registry: options.worker_type_registry,
            now: options.now(),
            signal: options.signal,
          },
        );
        if (
          delivered.fate instanceof PromptDeliveryRefused ||
          delivered.fate instanceof PromptDeliverySuppressed
        )
          return false;
        return true;
      } catch (error) {
        if (error instanceof ConversationStartAborted || is_shutdown_business_cancellation(error))
          throw error;
        console.error(
          `memory-loss notice could not be sent (ticket=${ticket_id} conversation=${conversation_id})`,
          error,
        );
        return false;
      }
    }, options.signal);
  });
}

/** The one prompt that asks a Worker whose run went idle mid-step to continue. */
export function step_continue_message_id(ticket_id: string, claim_revision: number): string {
  return `${worker_memory.worker_step_message_id_for_claim(ticket_id, claim_revision)}:continue`;
}
/**
 * The Worker's own run stopped: its activity is idle, and the turn that ended was started by
 * Panels (an opener, a continue prompt or a background notice), not by a person or an agent
 * talking to it, and was not interrupted. A failed turn already wakes its supervisor.
 */
function run_stopped_on_its_own(
  sql: import('../core/database/contracts.ts').ReadSql,
  conversation_id: string,
): boolean {
  if (published_attention(sql, [conversation_id]).get(conversation_id)?.activity !== 'idle')
    return false;
  const ending = sql.get<{ ending: string | null }>(
    "SELECT json_extract(payload,'$.ending') AS ending FROM conversation_events WHERE conversation_id=? AND kind='turn_ended' ORDER BY sequence DESC LIMIT 1",
    [conversation_id],
  );
  if (ending === undefined || ending.ending !== 'completed') return false;
  const prompt = sql.get<{ system_generated: number | null }>(
    "SELECT json_extract(payload,'$.system_generated') AS system_generated FROM conversation_events WHERE conversation_id=? AND kind='prompt' ORDER BY sequence DESC LIMIT 1",
    [conversation_id],
  );
  return prompt !== undefined && !!prompt.system_generated;
}
const IDLE_MID_STEP_SQL = `SELECT id,conversation_id FROM tickets INDEXED BY idx_tickets_stage
    WHERE (stage<'done' OR stage>'done') AND worker_step_claim='out' AND pending_proposal IS NULL
      AND is_backlogged=0 AND conversation_id IS NOT NULL`;
/**
 * Tickets whose step is out while their Worker's run stopped on its own and no proposal was
 * filed. A live background task, a running turn or a blocker is not that.
 */
export function ticket_ids_idle_mid_step(sql: import('../core/database/contracts.ts').ReadSql) {
  const blocked = blocked_ticket_ids(sql);
  return sql
    .all<{ id: string; conversation_id: string }>(IDLE_MID_STEP_SQL)
    .filter((row) => !blocked.has(row.id) && run_stopped_on_its_own(sql, row.conversation_id))
    .map((row) => row.id);
}
function ticket_is_idle_mid_step(
  sql: import('../core/database/contracts.ts').ReadSql,
  ticket_id: string,
): boolean {
  const row = sql.get<{ conversation_id: string }>(`${IDLE_MID_STEP_SQL} AND id=?`, [ticket_id]);
  return (
    row !== undefined &&
    !blocked_ticket_ids(sql).has(ticket_id) &&
    run_stopped_on_its_own(sql, row.conversation_id)
  );
}
/**
 * A Worker's run went idle with its step out and no proposal. The first time, ask it once to
 * continue. If that prompt has an outcome and the run is idle again, the step stopped.
 */
export async function continue_or_stop_idle_step(
  ticket_id: string,
  options: WorkerStepStartOptions,
): Promise<boolean> {
  return options.conversation_system.write_admission.lease('save', async (admitted) => {
    if (!admitted) return false;
    const database = options.connect_database();
    const system = options.conversation_system;
    if (
      !database.read((sql) =>
        automatic_ticket_admitted(sql, ticket_id, options.automatic_tickets_created_after),
      )
    )
      return false;
    return conversation_start.conversation_link_lock(`ticket:${ticket_id}`).run(async () => {
      const ticket = database.read((sql) => tickets_data.read_ticket(sql, ticket_id));
      const conversation_id = ticket.conversation_id;
      if (
        conversation_id === null ||
        ticket.worker_step_claim !== 'out' ||
        ticket.pending_proposal !== null ||
        !database.read((sql) => ticket_is_idle_mid_step(sql, ticket_id)) ||
        database.read((sql) => recipient_lifecycle(sql, { kind: 'ticket', id: ticket_id }).retiring)
      )
        return false;
      if (
        (await observe_conversation_operation(
          () => system.is_running(conversation_id),
          options.signal,
        )) ||
        (
          await observe_conversation_operation(
            () => system.sender_message_ids_awaiting_outcome(conversation_id),
            options.signal,
          )
        ).size > 0
      )
        return false;
      const revision = ticket.worker_step_claim_revision;
      const continue_id = step_continue_message_id(ticket_id, revision);
      const field = gating_field(ticket.workflow, ticket.stage);
      const label = ticket.workflow.fields.find((value) => value.id === field)?.label ?? 'Stage';
      const stop = () =>
        database.write((sql) =>
          worker_step.apply_worker_step_event(
            sql,
            ticket_id,
            { kind: 'stopped_without_proposal', claim_revision: revision, stage_label: label },
            options.now(),
          ),
        );
      const asked = database.read(
        (sql) =>
          sql.get('SELECT 1 FROM recipient_deliveries WHERE submission_id=?', [
            `${conversation_id}:${continue_id}`,
          ]) !== undefined || recipient_outcome(sql, conversation_id, continue_id) !== null,
      );
      if (asked) {
        // Still on its way: the run is not idle for this purpose yet.
        if (database.read((sql) => recipient_outcome(sql, conversation_id, continue_id)) === null)
          return false;
        stop();
        return true;
      }
      try {
        const delivered = await conversation_start.send_to_ticket_conversation(
          system,
          database,
          ticket_id,
          text_message_content(step_continue_prompt(ticket, label)),
          {
            conversation_id,
            sender_label: LOOP_SENDER_LABEL,
            mode: 'queue',
            sender_message_id: continue_id,
            worker_type_registry: options.worker_type_registry,
            now: options.now(),
            signal: options.signal,
          },
        );
        if (
          delivered.fate instanceof PromptDeliveryRefused ||
          delivered.fate instanceof PromptDeliverySuppressed
        )
          stop();
        return true;
      } catch (error) {
        if (error instanceof ConversationStartAborted || is_shutdown_business_cancellation(error))
          throw error;
        console.error(
          `continue prompt could not be sent (ticket=${ticket_id} conversation=${conversation_id})`,
          error,
        );
        return false;
      }
    }, options.signal);
  });
}

/** Candidate scanning, timer backstop, and per-Ticket task ownership. */
export class WorkerStepReadinessLoop {
  private readonly controllers = new Map<string, AbortController>();
  private readonly in_flight = new Map<string, Promise<unknown>>();
  private readonly ticket_destinations = new Map<string, string>();
  private last_destination: string | null = null;
  private readonly actual = new Set<Promise<void>>();
  private closing: Promise<void> | undefined;
  private shutdown_settlement: Promise<void> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private interval_ms: number | undefined;
  private stop_requested = false;
  private poll_queued = false;
  private readonly options: WorkerStepStartOptions & { before_poll?: () => boolean };
  constructor(options: WorkerStepStartOptions & { before_poll?: () => boolean }) {
    this.options = options;
  }
  private ready_ticket_ids(): string[] {
    const database = this.options.connect_database();
    return database.read((sql) => {
      // Every workflow ends in exactly one terminal stage, named done (worker_types/registry.ts).
      // The stage index skips done Tickets without reading their workflow copies.
      const rows = sql.all<{ id: string }>(`SELECT t.id FROM tickets t INDEXED BY idx_tickets_stage
        WHERE (t.stage<'done' OR t.stage>'done')
          AND t.integrity_error_reason IS NULL AND t.is_backlogged=0
          AND t.worker_step_claim='none' AND t.pending_proposal IS NULL
          AND NOT EXISTS (SELECT 1 FROM json_each(t.workflow_json, '$.stages') stage
            WHERE json_extract(stage.value, '$.id')=t.stage
              AND json_extract(stage.value, '$.is_terminal'))
        ORDER BY t.updated_at, t.id`);
      this.ticket_destinations.clear();
      let ready = rows
        .filter(({ id }) => {
          try {
            const ticket = tickets_data.read_ticket(sql, id);
            if (
              conversation_start.configured_ticket_execution_refusal(database, sql, ticket) !== null
            )
              return false;
            if (
              !worker_step_readiness.is_ready_for_worker_step(sql, ticket, {
                worker_type_definition: ticket.workflow,
              })
            )
              return false;
            this.ticket_destinations.set(id, ticket.machine_id);
            return true;
          } catch (error) {
            if (error instanceof PlannerError && error.code === 'not_found') return false;
            throw error;
          }
        })
        .map(({ id }) => id);
      const starts = this.options.conversation_system.start_admission;
      if (starts) {
        starts.retain_deferred(
          'worker-preparation:',
          new Set(ready.map((id) => `worker-preparation:${id}`)),
        );
        ready.sort(
          (left, right) =>
            starts.priority([`worker-preparation:${left}`])[1] -
            starts.priority([`worker-preparation:${right}`])[1],
        );
      }
      const groups = new Map<string, string[]>();
      for (const id of ready) {
        const destination = this.ticket_destinations.get(id)!;
        const group = groups.get(destination) ?? [];
        group.push(id);
        groups.set(destination, group);
      }
      let destinations = [...groups.keys()];
      const previous =
        this.last_destination === null ? -1 : destinations.indexOf(this.last_destination);
      if (previous >= 0)
        destinations = [
          ...destinations.slice(previous + 1),
          ...destinations.slice(0, previous + 1),
        ];
      ready = [];
      while (destinations.length) {
        const destination = destinations.shift()!;
        const group = groups.get(destination)!;
        ready.push(group.shift()!);
        if (group.length) destinations.push(destination);
      }
      return ready;
    });
  }
  private schedule(ticket_id: string, task: 'step' | 'memory' | 'idle' = 'step'): boolean {
    if (this.stop_requested || this.in_flight.has(ticket_id)) return false;
    const destination =
      this.ticket_destinations.get(ticket_id) ??
      this.options
        .connect_database()
        .read(
          (sql) =>
            sql.get<{ machine_id: string }>('SELECT machine_id FROM tickets WHERE id=?', [
              ticket_id,
            ])?.machine_id,
        );
    if (destination === undefined) return false;
    if (
      !this.options
        .connect_database()
        .read((sql) =>
          automatic_ticket_admitted(sql, ticket_id, this.options.automatic_tickets_created_after),
        )
    )
      return false;
    const controller = new AbortController();
    const operations = conversation_operation_scope(controller.signal);
    this.controllers.set(ticket_id, controller);
    const options = { ...this.options, signal: controller.signal };
    const work = Promise.resolve().then<unknown>(() =>
      task === 'memory'
        ? tell_a_worker_it_lost_its_memory(ticket_id, options)
        : task === 'idle'
          ? continue_or_stop_idle_step(ticket_id, options)
          : start_ready_worker_step(ticket_id, options),
    );
    this.in_flight.set(ticket_id, work);
    this.last_destination = destination;
    const actual = work
      .then(
        () => {},
        () => {},
      )
      .then(() => operations.settled());
    this.actual.add(actual);
    void actual.finally(() => this.actual.delete(actual)).catch(() => {});
    void work
      .catch((error) => {
        if (error instanceof ConversationStartAborted) return;
        console.error(
          `worker step task ended in an unhandled failure (ticket=${ticket_id})`,
          error,
        );
      })
      .finally(() => {
        this.in_flight.delete(ticket_id);
        this.controllers.delete(ticket_id);
      });
    return true;
  }
  poll_once(): string[] {
    if (this.stop_requested || this.options.before_poll?.()) return [];
    const ids = this.ready_ticket_ids().filter((id) => this.schedule(id));
    try {
      this.tell_every_worker_that_lost_its_memory();
    } catch (error) {
      console.error('memory-loss notices could not be scanned for', error);
    }
    try {
      for (const id of this.options.connect_database().read(ticket_ids_idle_mid_step))
        this.schedule(id, 'idle');
    } catch (error) {
      console.error('idle steps could not be scanned for', error);
    }
    return ids;
  }
  tell_every_worker_that_lost_its_memory(): string[] {
    return this.options
      .connect_database()
      .read(worker_memory.ticket_ids_holding_an_unanswered_memory_loss)
      .filter((id) => this.schedule(id, 'memory'));
  }
  async drain(): Promise<void> {
    const results = await Promise.allSettled([...this.in_flight.values()]);
    for (const result of results) {
      if (result.status === 'rejected' && !(result.reason instanceof ConversationStartAborted))
        throw result.reason;
    }
  }
  /** Commits in one turn of the event loop share one poll, and it runs after their answer. */
  wake(): void {
    if (this.stop_requested || this.interval_ms === undefined || this.poll_queued) return;
    this.poll_queued = true;
    setImmediate(() => {
      this.poll_queued = false;
      if (!this.stop_requested) this.tick();
    });
  }
  private tick(): void {
    clearTimeout(this.timer);
    try {
      this.poll_once();
    } catch (error) {
      console.error('worker-step readiness poll failed', error);
    }
    if (!this.stop_requested) {
      const fallback = this.interval_ms! / 1000;
      const delay =
        this.options.conversation_system.start_admission?.poll_delay(fallback) ?? fallback;
      this.timer = setTimeout(() => this.tick(), delay * 1000);
    }
  }
  start(interval_seconds: number): void {
    if (this.interval_ms !== undefined || this.stop_requested)
      throw new Error('worker-step readiness loop already started or stopped');
    this.interval_ms = interval_seconds * 1000;
    this.tick();
  }
  settled(): Promise<void> {
    return this.shutdown_settlement ?? Promise.all([this.drain(), ...this.actual]).then(() => {});
  }
  stop(options: StopOptions): Promise<void> {
    if (this.closing) return this.closing;
    this.stop_requested = true;
    clearTimeout(this.timer);
    const deadline = options.deadline;
    this.shutdown_settlement = Promise.allSettled([this.drain(), ...this.actual]).then(
      (results) => {
        const failure = results.find((result) => result.status === 'rejected');
        if (failure?.status === 'rejected') throw failure.reason;
      },
    );
    this.closing = observe_shutdown(
      this.shutdown_settlement,
      { deadline },
      'Shutdown deadline expired; ownership retained: worker readiness',
      ['worker readiness'],
    );
    // Cancel caller observers now. Their raw operation scopes remain owned above.
    for (const controller of this.controllers.values()) controller.abort();
    return this.closing;
  }
}
