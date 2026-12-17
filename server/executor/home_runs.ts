import { canonical_principal } from '../agent_identity/data.ts';
/** Retained Mac children and restart recovery, with durable assignments and owned waits. */
import { same_reference } from './child_reference.ts';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { setTimeout as pause } from 'node:timers/promises';
import {
  BackendSpawnFailed,
  UserInputAnswerWriteFailed,
} from '../conversation/backends/contracts.ts';
import type {
  BackendChildFactory,
  BackendEventSink,
  ChildReference,
  RetainedBackendChildFactory,
  RetainedBackendRun,
} from '../conversation/backends/contracts.ts';
import { record_cancellation } from '../conversation/cancellations.ts';
import type { ResolvedConversationStart } from '../conversation/contracts.ts';
import type { UndeliveredTurnPrompt } from '../conversation/record/contracts.ts';
import { close_machine_interruption_of_turn } from '../conversation/deploy_interruptions/data.ts';
import { admit_remote_integer, admit_remote_turn } from '../conversation/runtime/remote_turn.ts';
import { observe_shutdown, is_shutdown_business_cancellation } from '../conversation/shutdown.ts';
import type { Database } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import type { Principal } from '../core/contracts.ts';
import { ORIGINAL_MAC_MACHINE_ID, supports_executor_versions } from '../execution_identity.ts';
import { ServerLifecycleError } from '../lifecycle/contracts.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';
import type { StallSource } from '../stalls/contracts.ts';
import { WAITS } from '../stalls/registry.ts';
import type { CleanupResult } from '../worker_supervision/contracts.ts';
import { cleanup_result } from '../worker_supervision/inspection.ts';
import { machine_unavailable_reason } from '../tickets/locale_configuration.ts';
import { read_ticket } from '../tickets/data/index.ts';
import { readProject } from '../projects/data/index.ts';
import { now_ms } from './clock.ts';
import { native_message_content } from './backend_events.ts';
import { CommandSettlementReason } from './contracts.ts';
import type { WireValue } from './contracts.ts';
import { ExecutorStore } from './data/runs.ts';
import type { ChildOwner } from './data/runs.ts';
import { steer_never_arrived } from './data/mailbox.ts';
import { ExecutorValidationError } from './protocol.ts';
import {
  STEER_DELIVERY_LIMIT_SECONDS,
  LEASE_INTERVAL_SECONDS,
  CLEANUP_RECHECK_TIMEOUT_SECONDS,
  DRAIN_RETRY_INITIAL_SECONDS,
  DRAIN_RETRY_MAX_SECONDS,
} from './configuration.ts';
import { worker_ticket_id } from '../worker_supervision/logic/worker_launch.ts';
import type { MachineRunConversations } from './run_contracts.ts';
import { read_canonical_skill_snapshot } from './data/skills.ts';
import { SqliteCommandMailbox } from './home_mailbox.ts';
import { MachinePresenceService } from './home_presence.ts';
import { LateSteer, MachineRemoteChild } from './home_remote_child.ts';
import { previous_manager_id } from '../managers/id_replacements.ts';
interface Drain {
  reference: ChildReference;
  replaced_by: string;
  drained: Promise<void>;
  resolve(): void;
  reached: boolean;
}
const MAILBOX_SETTLEMENTS = new Set<string>([
  CommandSettlementReason.executor_process_replaced,
  CommandSettlementReason.steer_turn_not_running,
  CommandSettlementReason.steer_delivery_limit_passed,
  CommandSettlementReason.delivery_withdrawn,
]);
function undelivered(
  turn: RetainedBackendRun['turn'],
  prompt: WireValue<'WritePrompt'>,
): UndeliveredTurnPrompt {
  return {
    turn_number: admit_remote_turn(turn).turn_number,
    content: native_message_content(prompt.content),
    sender_content: native_message_content(prompt.sender_content),
    sender_label: prompt.sender_label,
    sender_message_count: admit_remote_integer(
      prompt.sender_message_count ?? 1,
      'Remote sender message count',
    ),
    mode: prompt.mode,
    model_change: prompt.model_change ?? null,
    reasoning_effort_change: prompt.reasoning_effort_change ?? null,
    reasoning_effort_is_set: prompt.reasoning_effort_is_set ?? false,
    automatic_compaction: prompt.automatic_compaction ?? false,
  };
}
export class MachineRuns {
  readonly machine_id: string;
  readonly store: ExecutorStore;
  readonly presence: MachinePresenceService;
  readonly mailbox: SqliteCommandMailbox;
  conversations: MachineRunConversations | null = null;
  readonly children = new Map<string, MachineRemoteChild>();
  private readonly database: Database;
  private readonly drains = new Map<string, Drain>();
  private readonly tasks = new Set<Promise<unknown>>();
  private readonly failures = new Set<unknown>();
  private readonly cancellation = new AbortController();
  private sealed = false;
  private stop_task: Promise<void> | null = null;
  private readonly actual_settlement: Promise<void>;
  private resolve_settlement!: () => void;
  private reject_settlement!: (error: unknown) => void;
  constructor(database: Database, presence: MachinePresenceService, mailbox: SqliteCommandMailbox) {
    this.database = database;
    this.presence = presence;
    this.mailbox = mailbox;
    this.machine_id = presence.machine_id;
    this.store = new ExecutorStore(database, this.machine_id);
    this.actual_settlement = new Promise<void>((resolve, reject) => {
      this.resolve_settlement = resolve;
      this.reject_settlement = reject;
    });
    void this.actual_settlement.catch(() => {});
    mailbox.settled_listener = this.command_settled;
  }
  private admit(): void {
    if (this.sealed) throw new ServerLifecycleError('Executor runs are closed.');
  }
  private continue_work(): void {
    if (this.sealed) throw this.cancellation.signal.reason;
  }
  private own<T>(work: () => Promise<T>, background = false): Promise<T> {
    if (this.sealed) return Promise.reject(new ServerLifecycleError('Executor runs are closed.'));
    const { promise: task, resolve, reject } = Promise.withResolvers<T>();
    this.tasks.add(task);
    void task.then(
      () => this.tasks.delete(task),
      (error) => {
        this.tasks.delete(task);
        if (background && !is_shutdown_business_cancellation(error)) {
          this.failures.add(error);
          console.warn('An owned executor run task failed.', error);
        }
      },
    );
    try {
      resolve(work());
    } catch (error) {
      reject(error);
    }
    return task;
  }
  require_conversations(): MachineRunConversations {
    if (this.conversations === null)
      throw new ServerLifecycleError('Executor runs require attached conversations.');
    return this.conversations;
  }
  create(options: Parameters<BackendChildFactory>[0]): MachineRemoteChild {
    this.admit();
    const owner = this.require_current_owner(options.resolved_start);
    const previous =
      owner.kind === 'manager'
        ? this.database.read((sql) => previous_manager_id(sql, owner.id))
        : null;
    const reference = this.assign_child(owner, options.resolved_start.conversation_id);
    const child = this.make_child(reference, {
      event_sink: options.event_sink,
      initial_history_complete: true,
      previous_manager_id: previous,
    });
    this.children.set(reference.child_id, child);
    return child;
  }
  as_factory(): RetainedBackendChildFactory {
    return Object.assign((options: Parameters<BackendChildFactory>[0]) => this.create(options), {
      recover: this.recover.bind(this),
      retained_runs: this.retained_runs.bind(this),
    });
  }
  retained_runs() {
    this.admit();
    return this.store.retained_runs();
  }
  recover(
    reference: ChildReference,
    options: { event_sink?: BackendEventSink | null } = {},
  ): MachineRemoteChild | null {
    this.admit();
    if (this.store.child_assignment(reference) === null) return null;
    const child = this.make_child(reference, {
      event_sink: options.event_sink ?? null,
      pending_prompt:
        this.store.retained_runs().find((run) => same_reference(run.reference, reference))
          ?.pending_prompt ?? null,
    });
    this.children.set(reference.child_id, child);
    return child;
  }
  private read_skill_snapshot = (
    start: ResolvedConversationStart,
  ): WireValue<'CanonicalSkillSnapshot'> => {
    this.admit();
    const owner = this.require_current_owner(start);
    return this.database.read((sql) => read_canonical_skill_snapshot(sql, owner));
  };
  private read_workspace_repository = (
    start: ResolvedConversationStart,
  ): WireValue<'WorkspaceRepository'> | null => {
    this.admit();
    const owner = this.require_current_owner(start);
    // Only a Ticket has a workspace repository.
    if (owner.kind !== 'ticket') return null;
    return this.database.read((sql) => {
      const ticket = read_ticket(sql, owner.id);
      if (ticket.project_id === null) return { repository_url: null, default_branch: null };
      const project = readProject(sql, ticket.project_id);
      return {
        repository_url: project.repository_url,
        default_branch: project.default_branch,
        starting_branch: ticket.starting_branch,
        ...sql.get<{ published_branch: string | null; published_revision: string | null }>(
          'SELECT published_branch,published_revision FROM tickets WHERE id=?',
          [ticket.id],
        ),
      };
    });
  };
  private assign_child(owner: ChildOwner, conversation_id: string): ChildReference {
    this.admit();
    const record = this.presence.record(),
      identity = this.presence.current_identity();
    if (
      record === null ||
      identity === null ||
      record.refusal !== null ||
      !supports_executor_versions(identity.protocol_version, identity.spool_format_version)
    )
      throw new BackendSpawnFailed(
        this.database.read((sql) => machine_unavailable_reason(this.machine_id, sql)),
      );
    if (
      owner.kind === 'manager' &&
      (!this.presence.is_present() ||
        record.lease?.manager_workspace_handoff !== true ||
        record.lease.admission_stopped)
    )
      throw new BackendSpawnFailed(
        'This machine must finish its update before it can open Manager workspaces',
      );
    const child = {
      executor_incarnation: identity.executor_incarnation,
      child_id: randomUUID(),
      conversation_id,
    };
    this.store.register_child(child, owner.kind, owner.id, now_ms());
    return child;
  }
  /** The child's owner, from the conversation's current identity. Its role identity must agree. */
  private require_current_owner(start: ResolvedConversationStart): ChildOwner {
    const principal = this.database.read((sql) => canonical_principal(sql, start.conversation_id));
    const identity = new Map(start.role_materials?.identity_environment_variables ?? []);
    const actor = identity.get('PLAN_ACTOR');
    if (actor === 'worker') {
      if (principal?.kind !== 'ticket' || worker_ticket_id(start) !== principal.id)
        throw new BackendSpawnFailed(
          "Machine runs require the Ticket's current conversation identity",
        );
      return { kind: 'ticket', id: principal.id };
    }
    if (actor === 'chief') {
      if (principal?.kind !== 'chief')
        throw new BackendSpawnFailed("Machine runs require the Chief's current conversation");
      return { kind: 'chief', id: principal.id };
    }
    if (actor === 'manager') {
      if (principal?.kind !== 'manager' || identity.get('PLAN_MANAGER_ID') !== principal.id)
        throw new BackendSpawnFailed("Machine runs require the Manager's current conversation");
      return { kind: 'manager', id: principal.id };
    }
    if (actor === undefined && principal === null)
      return { kind: 'conversation', id: start.conversation_id };
    throw new BackendSpawnFailed('The conversation identity does not match its owner');
  }
  private make_child(
    reference: ChildReference,
    options: ConstructorParameters<typeof MachineRemoteChild>[3] = {},
  ): MachineRemoteChild {
    return new MachineRemoteChild(reference, this, this.read_skill_snapshot, {
      initial_history_complete: false,
      workspace_repository_supplier: this.read_workspace_repository,
      ...options,
    });
  }
  retire_child(reference: ChildReference): void {
    const proxy = this.children.get(reference.child_id);
    if (proxy !== undefined && same_reference(proxy.reference, reference))
      this.children.delete(reference.child_id);
  }
  machine_is_present(): boolean {
    return this.presence.is_present();
  }
  recheck_cleanup(source: ChildReference, ticket_id: string): Promise<CleanupResult> {
    return this.own(async () => {
      const current = this.presence.current_identity();
      if (current === null || !this.presence.is_present())
        return cleanup_result(false, 'The executor is not reachable for a cleanup inspection');
      const deadline = performance.now() + CLEANUP_RECHECK_TIMEOUT_SECONDS * 1000;
      const command: WireValue<'ChildCommand'> = {
        command_id: randomUUID(),
        child: {
          executor_incarnation: current.executor_incarnation,
          child_id: source.child_id,
          conversation_id: source.conversation_id,
        },
        operation: 'recheck_cleanup',
        turn: null,
        arguments: { kind: 'recheck_cleanup', source, ticket_id },
      };
      const placed = await this.mailbox.put_child_command(command, {
        signal: this.cancellation.signal,
      });
      if (!('command_sequence' in placed))
        return cleanup_result(false, String(placed.result.reason ?? 'Cleanup source refused'));
      const result = await this.mailbox.wait_result(
        command.command_id,
        Math.max(0, (deadline - performance.now()) / 1000),
        { signal: this.cancellation.signal },
      );
      const outcome = result?.child_outcome;
      if (outcome == null)
        return cleanup_result(false, 'The cleanup inspection did not return before its deadline');
      const reason = String(outcome.result.reason ?? 'Cleanup inspection returned no proof');
      if (outcome.disposition !== 'succeeded' || outcome.result.complete !== true)
        return cleanup_result(false, reason);
      const remaining = deadline - performance.now();
      if (remaining <= 0)
        return cleanup_result(false, 'Cleanup passed; a fresh executor lease is still pending');
      const timeout = AbortSignal.timeout(Math.ceil(remaining));
      try {
        await this.presence.wait_until_drained(source.conversation_id, {
          signal: AbortSignal.any([timeout, this.cancellation.signal]),
        });
      } catch (error) {
        if (!timeout.aborted || this.cancellation.signal.aborted) throw error;
        return cleanup_result(false, 'Cleanup passed; a fresh executor lease is still pending');
      }
      return cleanup_result(true, reason);
    });
  }
  put(command: WireValue<'ChildCommand'>): Promise<boolean> {
    return this.own(
      async () =>
        'command_sequence' in
        (await this.mailbox.put_child_command(command, { signal: this.cancellation.signal })),
    );
  }
  start_command(child: ChildReference) {
    return this.mailbox.start_command(child);
  }
  wait_prompt_result(
    command: WireValue<'ChildCommand'>,
    options: { signal: AbortSignal },
  ): Promise<WireValue<'CommandOutcome'>> {
    return this.own(async () => {
      const result = await this.mailbox.wait_result(command.command_id, null, {
        signal: AbortSignal.any([options.signal, this.cancellation.signal]),
      });
      this.continue_work();
      const outcome = result?.child_outcome;
      if (
        result?.command_id !== command.command_id ||
        outcome == null ||
        outcome.command_id !== command.command_id ||
        !same_reference(outcome.child, command.child)
      )
        throw new ExecutorValidationError('Prompt outcome does not match its command');
      return outcome;
    });
  }
  supports_steer_file_preparation(child: ChildReference): boolean {
    const record = this.presence.record();
    return (
      this.presence.is_present() &&
      record?.lease?.prepare_steer_files === true &&
      !record.lease.admission_stopped &&
      record.executor_incarnation === child.executor_incarnation
    );
  }
  prepare_steer_files(
    command: WireValue<'ChildCommand'>,
  ): Promise<WireValue<'CommandOutcome'> | null> {
    return this.own(async () => {
      if (!this.supports_steer_file_preparation(command.child) || !(await this.put(command)))
        return null;
      while (
        this.supports_steer_file_preparation(command.child) &&
        this.store.child_assignment(command.child) !== null
      ) {
        const result = await this.mailbox.wait_result(command.command_id, LEASE_INTERVAL_SECONDS, {
          signal: this.cancellation.signal,
        });
        this.continue_work();
        if (result === null) continue;
        const outcome = result.child_outcome;
        if (
          result.command_id !== command.command_id ||
          outcome == null ||
          outcome.command_id !== command.command_id ||
          !same_reference(outcome.child, command.child)
        )
          throw new ExecutorValidationError('File preparation outcome does not match its command');
        return outcome;
      }
      await this.mailbox.withdraw_waiting(
        command.command_id,
        CommandSettlementReason.delivery_withdrawn,
      );
      return null;
    });
  }
  deliver_steer(
    command: WireValue<'ChildCommand'>,
  ): Promise<WireValue<'CommandOutcome'> | LateSteer | null> {
    return this.own(async () => {
      if (!(await this.put(command))) return null;
      let result = await this.mailbox.wait_result(
        command.command_id,
        STEER_DELIVERY_LIMIT_SECONDS,
        { signal: this.cancellation.signal },
      );
      this.continue_work();
      if (result === null) {
        if (
          await this.mailbox.withdraw_waiting(
            command.command_id,
            CommandSettlementReason.steer_delivery_limit_passed,
          )
        )
          return null;
        this.continue_work();
        result = await this.mailbox.wait_result(command.command_id, 0, {
          signal: this.cancellation.signal,
        });
        this.continue_work();
        if (result === null)
          return new LateSteer(this.own(() => this.steer_not_delivered(command.command_id), true));
      }
      const outcome = result.child_outcome ?? null;
      return outcome === null ||
        (outcome.disposition === 'refused' &&
          typeof outcome.result.reason === 'string' &&
          MAILBOX_SETTLEMENTS.has(outcome.result.reason))
        ? null
        : outcome;
    });
  }
  private async steer_not_delivered(command_id: string): Promise<boolean> {
    const result = await this.mailbox.wait_result(command_id, null, {
      signal: this.cancellation.signal,
    });
    return steer_never_arrived(result?.child_outcome ?? null);
  }
  stop(command: WireValue<'ChildCommand'>): Promise<WireValue<'CommandOutcome'>>;
  stop(options: StopOptions): Promise<void>;
  stop(
    value: WireValue<'ChildCommand'> | StopOptions,
  ): Promise<WireValue<'CommandOutcome'>> | Promise<void> {
    if ('deadline' in value) return this.stop_owner(value);
    const command = value;
    return this.own(async () => {
      const replaced: WireValue<'CommandOutcome'> = {
        command_id: command.command_id,
        child: command.child,
        disposition: 'succeeded',
        result: { reason: CommandSettlementReason.executor_process_replaced },
      };
      if (!(await this.put(command))) {
        await this.closed_without_stop(command.child);
        return replaced;
      }
      const result = await this.mailbox.wait_result(command.command_id, null, {
        signal: this.cancellation.signal,
      });
      this.continue_work();
      const outcome = result?.child_outcome;
      if (outcome == null) throw new Error('a stop settled without its outcome');
      if (outcome.result.reason === CommandSettlementReason.executor_process_replaced) {
        await this.closed_without_stop(command.child);
        return replaced;
      }
      if (
        outcome.disposition === 'succeeded' &&
        !this.store.has_closed_child_assignment(command.child)
      )
        this.store.close_child(command.child, now_ms());
      return outcome;
    });
  }
  private async closed_without_stop(child: ChildReference): Promise<void> {
    this.continue_work();
    if (this.store.has_closed_child_assignment(child)) return;
    const current = this.presence.current_identity();
    if (current === null || current.executor_incarnation === child.executor_incarnation) return;
    const drain = this.start_drain(child, current.executor_incarnation);
    await drain.drained;
    this.continue_work();
    if (drain.reached) this.store.close_child(child, now_ms());
  }
  save_answer(command: WireValue<'ChildCommand'>): Promise<boolean> {
    return this.own(async () => {
      const args = command.arguments;
      if (
        args.kind === 'answer_user_input' &&
        args.answers.some((answer) => answer.attachments?.length) &&
        (this.presence.current_identity()?.protocol_version ?? 0) < 28
      )
        throw new UserInputAnswerWriteFailed(
          'Update the executor to attach files to a question answer.',
        );
      const conversations = this.require_conversations();
      let inserted = false;
      if (command.turn !== null)
        await conversations.emit_answer(admit_remote_turn(command.turn), async () => {
          this.continue_work();
          inserted = await this.put(command);
        });
      return inserted;
    });
  }
  cancel_initial_delivery(child: ChildReference, command_ids: readonly string[]): Promise<boolean> {
    return this.own(async () => {
      let may_have_sent = false;
      for (const command_id of command_ids) {
        this.continue_work();
        await this.mailbox.withdraw_waiting(command_id, CommandSettlementReason.delivery_withdrawn);
        this.continue_work();
        const row = this.mailbox.command_row(command_id);
        const command = row?.command.child_command;
        if (command == null) continue;
        if (!same_reference(command.child, child))
          throw new ExecutorValidationError('initial command belongs to another child');
        const outcome = row?.result?.child_outcome;
        if (
          command.operation === 'write_prompt' &&
          !(outcome != null && outcome.disposition === 'refused')
        )
          may_have_sent = true;
      }
      return may_have_sent;
    });
  }
  private command_settled = (
    command: WireValue<'MailboxCommand'>,
    result: WireValue<'CommandResult'>,
  ): void | Promise<void> => {
    const child = command.child_command,
      outcome = result.child_outcome;
    if (
      this.sealed ||
      child == null ||
      outcome == null ||
      command.command_id !== child.command_id ||
      result.command_id !== command.command_id ||
      outcome.command_id !== child.command_id ||
      !same_reference(outcome.child, child.child)
    )
      return;
    if (
      child.turn !== null &&
      ((child.operation === 'write_prompt' &&
        outcome.disposition !== 'succeeded' &&
        !(
          typeof outcome.result.reason === 'string' &&
          MAILBOX_SETTLEMENTS.has(outcome.result.reason)
        )) ||
        child.operation === 'steer')
    ) {
      // Completion can require a prompt or steer receipt that this publisher releases.
      // Retain the work through shutdown, but never join it inside publication.
      void this.own(
        () => this.require_conversations().reconcile_remote_command(child, outcome),
        true,
      );
    }
    if (
      child.operation === 'write_prompt' &&
      child.turn !== null &&
      outcome.disposition === 'succeeded' &&
      same_reference(outcome.child, child.child) &&
      outcome.result.agent_acceptance_proven === true
    ) {
      const turn = child.turn;
      return this.own(
        () => this.require_conversations().confirm_remote_prompt_accepted(child.child, turn),
        true,
      );
    }
    if (
      child.operation !== 'cancel_running_turn' ||
      outcome.disposition === 'succeeded' ||
      outcome.result.cancellation === 'unconfirmed' ||
      outcome.result.reason === CommandSettlementReason.executor_process_replaced ||
      outcome.result.reason === CommandSettlementReason.cancel_turn_no_longer_active
    )
      return;
    void this.own(() => this.retire_after_failed_cancel(child.child), true);
  };
  private async retire_after_failed_cancel(reference: ChildReference): Promise<void> {
    const conversations = this.require_conversations();
    const wait = WAITS.track('machine_cancel_retirement', reference.child_id, {
      detail: 'Retiring an agent whose cancel failed',
      conversation_id: reference.conversation_id,
    });
    try {
      let proxy = this.children.get(reference.child_id);
      if (proxy === undefined || !same_reference(proxy.reference, reference)) {
        if (this.store.child_assignment(reference) === null) return;
        proxy = this.make_child(reference);
        this.children.set(reference.child_id, proxy);
      }
      // A refused or uncertain cancel may leave the source running, even if a later
      // turn already reached this child. Bind cleanup to its current durable turn.
      const turn_number = this.database.read(
        (sql) =>
          sql.get<{ turn_number: number }>(
            "SELECT turn_number FROM machine_runs WHERE conversation_id=? AND child_id=? AND executor_incarnation=? AND stop_state!='closed' AND turn_number>0",
            [reference.conversation_id, reference.child_id, reference.executor_incarnation],
          )?.turn_number,
      );
      const cancellation =
        turn_number === undefined
          ? undefined
          : record_cancellation(
              this.database,
              { conversation_id: reference.conversation_id, turn_number },
              reference,
              'stop',
              { reason: 'failed_cancel_cleanup', subsystem: 'executor' },
              now_ms(),
            );
      try {
        await proxy.stop(undefined, cancellation?.command);
      } catch (error) {
        if (is_shutdown_business_cancellation(error)) throw error;
        console.warn(
          `A machine agent whose cancel failed did not stop: conversation=${reference.conversation_id}`,
          error,
        );
        return;
      }
      this.continue_work();
      await conversations.confirm_remote_child_termination(reference);
    } finally {
      wait.close();
    }
  }
  authority(child: ChildReference): Principal {
    const binding = this.store.child_assignment(child);
    if (binding === null)
      throw new PlannerError('agent_forbidden', 'child has no VPS assignment', {});
    return { kind: binding[0] as Principal['kind'], id: binding[1] };
  }
  owns_conversation(conversation_id: string): boolean {
    return this.store
      .retained_runs()
      .some(
        (run) => run.reference.conversation_id === conversation_id && !run.retirement_confirmed,
      );
  }
  validate_stop(outcome: WireValue<'CommandOutcome'>): void {
    const row = this.mailbox.command_row(outcome.command_id);
    if (row !== null) {
      const command = row.command.child_command;
      if (
        command == null ||
        command.operation !== 'stop' ||
        !same_reference(command.child, outcome.child)
      )
        throw new ExecutorValidationError('child_stopped conflicts with its command');
      if (
        this.store.child_assignment(outcome.child) === null &&
        !this.store.has_closed_child_assignment(outcome.child)
      )
        this.authority(outcome.child);
    } else this.authority(outcome.child);
    if (outcome.disposition !== 'succeeded')
      throw new ExecutorValidationError('child_stopped requires successful exact-child stop');
  }
  accept_stop_receipt(
    outcome: WireValue<'CommandOutcome'>,
    receipt: WireValue<'AcceptanceReceipt'>,
  ): Promise<void> {
    return this.own(async () => {
      const conversations = this.require_conversations();
      if (
        receipt.result.stop_command_id !== outcome.command_id ||
        !isDeepStrictEqual(receipt.result.stopped_child, outcome.child)
      ) {
        if (!Object.hasOwn(receipt.result, 'stop_command_id'))
          await this.mailbox.finish_by_proof(outcome.command_id, outcome);
        return;
      }
      const awaited = this.mailbox.has_waiter(outcome.command_id);
      await this.mailbox.finish_by_proof(outcome.command_id, outcome);
      this.continue_work();
      if (!this.store.has_closed_child_assignment(outcome.child))
        this.store.close_child(outcome.child, now_ms());
      if (!awaited)
        void this.own(() => conversations.confirm_remote_child_termination(outcome.child), true);
    });
  }
  incarnation_replaced(_replaced: string, current: string): Promise<void> {
    return this.own(async () => {
      this.require_conversations();
      for (const reference of this.store.unresolved_runs_of_replaced_incarnations())
        this.start_drain(reference, current);
    });
  }
  resume_replacement_drains(): Promise<void> {
    return this.own(async () => {
      const conversations = this.require_conversations();
      for (const [
        conversation_id,
        sequence,
        command_id,
        never_arrived,
      ] of this.mailbox.late_steers_left_by_a_restart()) {
        this.continue_work();
        const native_sequence = admit_remote_integer(sequence, 'Remote steer sequence');
        const verdict =
          never_arrived === null
            ? this.own(() => this.steer_not_delivered(command_id), true)
            : Promise.resolve(never_arrived);
        await conversations.await_late_steer(conversation_id, native_sequence, verdict);
      }
      this.continue_work();
      const current = this.presence.current_identity();
      if (current === null) return;
      await this.incarnation_replaced('', current.executor_incarnation);
      this.continue_work();
      this.close_rewritten_interruptions();
      for (const [
        child,
        turn_number,
        prompt,
        written,
        started,
      ] of this.mailbox.prompts_written_again()) {
        if (!written)
          void this.own(
            () =>
              conversations.resume_undelivered_prompt(
                child,
                undelivered({ conversation_id: child.conversation_id, turn_number }, prompt),
                { start_needed: !started },
              ),
            true,
          );
      }
    });
  }
  private close_rewritten_interruptions(conversation_id: string | null = null): void {
    this.continue_work();
    for (const [child, turn_number, _prompt, written] of this.mailbox.prompts_written_again()) {
      if (written && (conversation_id === null || conversation_id === child.conversation_id))
        this.database.write((tx) =>
          close_machine_interruption_of_turn(
            tx,
            child.conversation_id,
            turn_number,
            'Its message was written again to a fresh agent.',
          ),
        );
    }
  }
  private start_drain(reference: ChildReference, current: string): Drain {
    this.continue_work();
    this.require_conversations();
    const existing = this.drains.get(reference.conversation_id);
    if (existing !== undefined && same_reference(existing.reference, reference)) return existing;
    let resolve!: () => void;
    const drained = new Promise<void>((done) => {
      resolve = done;
    });
    const drain = { reference, replaced_by: current, drained, resolve, reached: false };
    this.drains.set(reference.conversation_id, drain);
    void this.own(() => this.drain(drain), true);
    return drain;
  }
  private async drain(drain: Drain): Promise<void> {
    this.require_conversations();
    const reference = drain.reference;
    try {
      await this.presence.wait_until_drained(reference.conversation_id, {
        signal: this.cancellation.signal,
      });
      this.continue_work();
      for (const command_id of this.mailbox.open_command_ids_of(reference)) {
        await this.mailbox.wait_result(command_id, null, { signal: this.cancellation.signal });
        this.continue_work();
      }
      drain.reached = true;
      drain.resolve();
      this.retire_child(reference);
      const wait = WAITS.track('vps_replacement_retiring', reference.conversation_id, {
        detail: "A replaced machine process's turn is not yet interrupted and recovered",
        conversation_id: reference.conversation_id,
      });
      try {
        await this.retry('retire', reference, () =>
          this.retire_replaced(reference, drain.replaced_by),
        );
      } finally {
        wait.close();
      }
      await this.retry('close', reference, async () => {
        this.store.close_child(reference, now_ms());
      });
    } finally {
      drain.resolve();
      if (this.drains.get(reference.conversation_id) === drain)
        this.drains.delete(reference.conversation_id);
    }
  }
  private async retire_replaced(reference: ChildReference, replaced_by: string): Promise<void> {
    const conversations = this.require_conversations();
    this.close_rewritten_interruptions(reference.conversation_id);
    const run = this.store.retained_runs().find((run) => same_reference(run.reference, reference));
    const prompt =
      run === undefined
        ? null
        : this.mailbox.prompt_withdrawn_at_replacement(reference, run.turn.turn_number);
    await conversations.retire_replaced_remote_child(reference, {
      replaced_by,
      undelivered_prompt:
        prompt === null || run === undefined ? null : undelivered(run.turn, prompt),
    });
  }
  private async retry(
    step: string,
    reference: ChildReference,
    work: () => Promise<unknown>,
  ): Promise<void> {
    let delay = DRAIN_RETRY_INITIAL_SECONDS;
    let failure_logged = false;
    while (true) {
      this.continue_work();
      try {
        await work();
        return;
      } catch (error) {
        if (is_shutdown_business_cancellation(error)) throw error;
        if (!failure_logged) {
          failure_logged = true;
          console.error(
            `The run of a replaced machine process failed to ${step}, retrying: conversation=${reference.conversation_id}`,
            error,
          );
        }
      }
      try {
        await pause(delay * 1000, undefined, { signal: this.cancellation.signal });
      } catch (error) {
        // timers/promises wraps the signal reason in its own AbortError.
        if (this.cancellation.signal.aborted) throw this.cancellation.signal.reason;
        throw error;
      }
      delay = Math.min(delay * 2, DRAIN_RETRY_MAX_SECONDS);
    }
  }
  stall_source(): StallSource {
    return new ReplacementStallSource(this.machine_id);
  }
  private stop_owner(options: StopOptions): Promise<void> {
    if (!this.sealed) {
      this.sealed = true;
      this.cancellation.abort(new DOMException('Executor runs are closed.', 'AbortError'));
      if (this.mailbox.settled_listener === this.command_settled)
        this.mailbox.settled_listener = null;
      for (const drain of this.drains.values()) drain.resolve();
      this.stop_task = this.finish_stop();
      void this.stop_task.then(this.resolve_settlement, this.reject_settlement);
    }
    return observe_shutdown(this.actual_settlement, options, 'Executor runs did not settle.', [
      'executor runs',
    ]);
  }
  private async finish_stop(): Promise<void> {
    const seen = new Set<Promise<unknown>>();
    let pending = [...this.tasks];
    while (pending.length) {
      for (const task of pending) seen.add(task);
      for (const result of await Promise.allSettled(pending))
        if (result.status === 'rejected' && !is_shutdown_business_cancellation(result.reason))
          this.failures.add(result.reason);
      pending = [...this.tasks].filter((task) => !seen.has(task));
    }
    if (this.failures.size)
      throw new AggregateError([...this.failures], 'Executor run shutdown failed.');
  }
  settled(): Promise<void> {
    return this.actual_settlement;
  }
}
export class ReplacementStallSource implements StallSource {
  readonly machine_id: string;
  constructor(machine_id: string = ORIGINAL_MAC_MACHINE_ID) {
    this.machine_id = machine_id;
  }
  tracked_waits(
    sql: Parameters<StallSource['tracked_waits']>[0],
    now: number,
  ): ReturnType<StallSource['tracked_waits']> {
    return sql
      .all<{ conversation_id: string; replaced_at_ms: number }>(
        "SELECT r.conversation_id,COALESCE(i.replaced_at_ms,i.first_leased_at_ms,?) AS replaced_at_ms FROM machine_runs AS r LEFT JOIN executor_incarnations AS i ON i.executor_incarnation=r.executor_incarnation LEFT JOIN machine_presence AS p ON p.machine_id=i.machine_id WHERE r.machine_id=? AND r.stop_state<>'closed' AND r.executor_incarnation IS NOT p.executor_incarnation ORDER BY r.rowid",
        [now, this.machine_id],
      )
      .map((row) => ({
        kind: 'machine_replacement_pending',
        wait_key: row.conversation_id,
        conversation_id: row.conversation_id,
        machine_id: null,
        detail: "A replaced machine process's items are still draining",
        started_at_ms: row.replaced_at_ms,
      }));
  }
}
