/** Durable rows own commands. This owner supplies only waits and commit announcements. */
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { observe_shutdown, is_shutdown_business_cancellation } from '../conversation/shutdown.ts';
import { ServerLifecycleError } from '../lifecycle/contracts.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';
import type { StallSource } from '../stalls/contracts.ts';
import type { AutomaticStartAdmission } from '../conversation/start_admission/index.ts';
import type {
  CommandSettlementReason,
  MailboxCounter,
  MailboxRow,
  MailboxSettlements,
  MailboxSettledListener,
  PromptWrittenAgain,
  LateSteerAfterRestart,
  WireValue,
} from './contracts.ts';
import { now_ms } from './clock.ts';
import { MAX_MAILBOX_WAIT_MS } from './configuration.ts';
import * as data from './data/mailbox.ts';
import { ExecutorValidationError } from './protocol.ts';
import { PlannerError } from '../core/contracts.ts';
import {
  CommandRunReceiverSlot,
  end_command_run,
  ended_before_start,
  read_command_run,
  record_command_run,
} from '../command_runs/home.ts';
import { CommandRunRefused } from '../command_runs/contracts.ts';
import { read_presence } from './home_presence_store.ts';
interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
  reject(reason: unknown): void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, failed) => {
    resolve = done;
    reject = failed;
  });
  return { promise, resolve, reject };
}
function abort_reason(signal: AbortSignal): unknown {
  if (is_shutdown_business_cancellation(signal.reason)) return signal.reason;
  return Object.assign(new DOMException('Mailbox request aborted.', 'AbortError'), {
    cause: signal.reason,
  });
}
function check_aborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abort_reason(signal);
}
function validate_wait(seconds: number | null): void {
  if (
    seconds !== null &&
    (!Number.isFinite(seconds) || Math.max(seconds, 0) * 1000 > MAX_MAILBOX_WAIT_MS)
  )
    throw new ExecutorValidationError(
      `Mailbox wait must be finite and at most ${MAX_MAILBOX_WAIT_MS} milliseconds.`,
    );
}
export function observe_executor_wait<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T>;
export function observe_executor_wait<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  timeout: number | null,
  on_cleanup_failure?: (error: unknown) => void,
): Promise<T | null>;
export function observe_executor_wait<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
  timeout: number | null = null,
  on_cleanup_failure?: (error: unknown) => void,
): Promise<T | null> {
  const observed = new Promise<T | null>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let finished = false;
    const finish = (outcome: { value: T | null } | { error: unknown }) => {
      if (finished) return;
      finished = true;
      const failures: unknown[] = [];
      try {
        clearTimeout(timer);
      } catch (error) {
        failures.push(error);
      }
      try {
        signal?.removeEventListener('abort', abort);
      } catch (error) {
        failures.push(error);
      }
      if (failures.length) {
        if ('error' in outcome) failures.push(outcome.error);
        const failure = new AggregateError(failures, 'Executor mailbox wait cleanup failed.');
        on_cleanup_failure?.(failure);
        console.error('Executor mailbox wait cleanup failed.', failure);
        reject(failure);
      } else if ('error' in outcome) reject(outcome.error);
      else resolve(outcome.value);
    };
    const abort = () => finish({ error: abort_reason(signal!) });
    // Both handlers settle the observed promise even when cleanup itself fails.
    void promise.then(
      (value) => finish({ value }),
      (error) => finish({ error }),
    );
    try {
      if (signal?.aborted) {
        abort();
        return;
      }
      signal?.addEventListener('abort', abort, { once: true });
      if (timeout !== null)
        timer = setTimeout(() => finish({ value: null }), Math.floor(Math.max(timeout, 0) * 1000));
    } catch (error) {
      finish({ error });
    }
  });
  return observed;
}

/**
 * Callers authenticate the executor and check its current identity before poll or record_results.
 * This mailbox checks persisted incarnation fences. Its caller owns the shared database lifetime.
 */
export class SqliteCommandMailbox {
  start_admission: AutomaticStartAdmission | null = null;
  settled_listener: MailboxSettledListener | null = null;
  /** The registry shares one receiver slot with every machine's mailbox and inbox. */
  command_runs: CommandRunReceiverSlot = new CommandRunReceiverSlot();
  private readonly waiters = new Map<string, Set<Deferred<WireValue<'CommandResult'>>>>();
  private readonly operations = new Set<Promise<unknown>>();
  private readonly cleanup_failures = new Set<unknown>();
  private readonly resource_join = deferred<void>();
  private readonly closed_waiter_error = new DOMException(
    'Executor mailbox is closed.',
    'AbortError',
  );
  private readonly poll_waits = new Set<Deferred<void>>();
  private high: number | null = null;
  private closed = false;
  private readonly clock: () => number;
  private readonly database: Database;
  readonly machine_id: string;

  constructor(database: Database, options: { clock?: () => number; machine_id?: string } = {}) {
    this.database = database;
    this.clock = options.clock ?? now_ms;
    this.machine_id = options.machine_id ?? ORIGINAL_MAC_MACHINE_ID;
    // Retain the raw rejection even when a bounded stop observer already expired.
    void this.resource_join.promise.catch(() => {});
  }
  private admit(signal?: AbortSignal): void {
    if (this.closed) throw new ServerLifecycleError('Executor mailbox is closed.');
    check_aborted(signal);
  }
  private wake_polls(): void {
    for (const wake of this.poll_waits) wake.resolve(undefined);
  }
  private retain<T>(operation: Promise<T>): Promise<T> {
    this.operations.add(operation);
    void operation.then(
      () => this.operations.delete(operation),
      () => this.operations.delete(operation),
    );
    return operation;
  }
  private observe<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T>;
  private observe<T>(
    promise: Promise<T>,
    signal: AbortSignal | undefined,
    timeout: number | null,
  ): Promise<T | null>;
  private observe<T>(
    promise: Promise<T>,
    signal?: AbortSignal,
    timeout: number | null = null,
  ): Promise<T | null> {
    return this.retain(
      observe_executor_wait(promise, signal, timeout, (error) => this.cleanup_failures.add(error)),
    );
  }
  private own<T>(work: () => T | Promise<T>): Promise<T> {
    const result = deferred<T>();
    this.retain(result.promise);
    void result.promise.then(
      () => {},
      (error) => {
        if (
          !this.cleanup_failures.has(error) &&
          !is_shutdown_business_cancellation(error) &&
          !(error instanceof ExecutorValidationError)
        )
          console.error('Executor mailbox operation failed.', error);
      },
    );
    try {
      result.resolve(work());
    } catch (error) {
      result.reject(error);
    }
    return result.promise;
  }
  private put<T extends WireValue<'MailboxCommand'> | WireValue<'CommandOutcome'>>(
    insert: (tx: TransactionSql, now: number) => T,
    silent: boolean,
    options: { signal?: AbortSignal },
  ): Promise<T> {
    this.admit(options.signal);
    const operation = this.own(() => {
      const { placed, high } = this.database.write(
        (tx) => {
          const placed = insert(tx, this.clock());
          return {
            placed,
            high:
              'command_sequence' in placed
                ? (this.high ?? data.high_sequence(tx, this.machine_id))
                : null,
          };
        },
        silent ? { changeSignal: 'silent' } : undefined,
      );
      return Promise.resolve().then(() => {
        if ('command_sequence' in placed) {
          const sequence = placed.command_sequence;
          let highest = high!;
          if (this.high !== null && this.high > highest) highest = this.high;
          this.high = highest > sequence ? highest : sequence;
          this.wake_polls();
        }
        return placed;
      });
    });
    return this.observe(operation, options.signal);
  }
  async put_child_command(
    command: WireValue<'ChildCommand'>,
    options: { signal?: AbortSignal } = {},
  ): Promise<WireValue<'MailboxCommand'> | WireValue<'CommandOutcome'>> {
    return this.put(
      (tx, now) => data.insert_child_command(tx, command, now, this.machine_id),
      false,
      options,
    );
  }
  async put_model_list_request(
    request: WireValue<'ModelListRequest'>,
    options: { signal?: AbortSignal } = {},
  ): Promise<WireValue<'MailboxCommand'>> {
    return this.put(
      (tx, now) => data.insert_model_list_request(tx, request, now, this.machine_id),
      true,
      options,
    );
  }
  async put_backend_request(
    request: WireValue<'BackendRequest'>,
    options: { signal?: AbortSignal } = {},
  ): Promise<WireValue<'MailboxCommand'>> {
    return this.put(
      (tx, now) => data.insert_backend_request(tx, request, now, this.machine_id),
      true,
      options,
    );
  }
  async put_work_move_request(
    request: WireValue<'WorkMoveSourceRequest'>,
    options: { signal?: AbortSignal } = {},
  ): Promise<WireValue<'MailboxCommand'>> {
    return this.put(
      (tx, now) => data.insert_work_move_request(tx, request, now, this.machine_id),
      true,
      options,
    );
  }
  async put_preview_request(
    request: WireValue<'PreviewRequest'>,
    options: { signal?: AbortSignal } = {},
  ): Promise<WireValue<'MailboxCommand'>> {
    return this.put(
      (tx, now) => data.insert_preview_request(tx, request, now, this.machine_id),
      true,
      options,
    );
  }
  /**
   * The run and its mailbox command commit together, once for each attempt. `in_transaction`
   * commits with them: the core marks its attempt sent there.
   */
  async put_command_run(
    request: WireValue<'CommandRunRequest'>,
    options: { signal?: AbortSignal; in_transaction?: (tx: TransactionSql) => void } = {},
  ): Promise<WireValue<'MailboxCommand'>> {
    return this.put(
      (tx, now) => {
        // The lease can change after the registry's check. Previous code cannot read a run.
        if (read_presence(tx, this.machine_id)?.lease?.command_runs !== true)
          throw new CommandRunRefused(
            'update_machine_code',
            "Update the Ticket's machine code before a command run.",
          );
        const placed = data.insert_command_run_request(tx, request, now, this.machine_id);
        record_command_run(tx, request, this.machine_id, placed.command_id, now);
        options.in_transaction?.(tx);
        return placed;
      },
      true,
      options,
    );
  }
  /**
   * Stops a run. A run that no machine process took yet ends here, as stopped, and its mailbox
   * command is withdrawn. Otherwise the machine gets the stop. An ended run needs nothing.
   */
  async put_command_run_stop(
    request: WireValue<'CommandRunStopRequest'>,
    options: { signal?: AbortSignal } = {},
  ): Promise<void> {
    this.admit(options.signal);
    const operation = this.own(async () => {
      const now = this.clock();
      const { placed, settled } = this.database.write((tx) => {
        const row = read_command_run(tx, request.attempt_id);
        if (
          row === null ||
          row.machine_id !== this.machine_id ||
          row.ticket_id !== request.ticket_id
        )
          throw new PlannerError(
            'not_found',
            'No command run of this attempt went to this machine.',
          );
        if (row.ended_at_ms !== null) return { placed: null, settled: [] as MailboxSettlements };
        if (data.is_waiting(tx, row.command_id)) {
          const settled = data.withdraw(tx, row.command_id, 'delivery_withdrawn', now);
          const detail =
            'The run stopped before it reached its machine, so the command never started.';
          end_command_run(
            tx,
            this.machine_id,
            ended_before_start(row, 'stopped', detail, now),
            this.command_runs,
          );
          return { placed: null, settled };
        }
        return {
          placed: data.insert_command_run_stop_request(tx, request, now, this.machine_id),
          settled: [] as MailboxSettlements,
        };
      });
      await this.publish_settlements(settled);
      if (placed !== null) {
        // The next read takes the new high sequence from the database.
        this.high = null;
        this.wake_polls();
      }
    });
    return this.observe(operation, options.signal);
  }
  /** Requires an authenticated executor whose identity the presence owner accepted as current. */
  async poll(
    identity: WireValue<'ExecutorIdentity'>,
    after: MailboxCounter,
    wait_seconds: number,
    options: { signal?: AbortSignal } = {},
  ): Promise<WireValue<'MailboxPollReply'>> {
    this.admit(options.signal);
    validate_wait(wait_seconds);
    return this.own(async () => {
      const deadline = performance.now() / 1000 + Math.max(wait_seconds, 0);
      const arrived = this.clock();
      const cursor = after;
      let prepared: data.PreparedFetch | undefined;
      while (!this.closed) {
        check_aborted(options.signal);
        const wake = deferred<void>();
        this.poll_waits.add(wake);
        try {
          const rows = this.database.write(
            (sql) =>
              data.read_fetch_rows(sql, identity.executor_incarnation, cursor, this.machine_id),
            { changeSignal: 'silent' },
          );
          if (this.closed) break;
          check_aborted(options.signal);
          prepared = await data.prepare_fetch(rows, prepared?.held);
          if (this.closed) break;
          check_aborted(options.signal);
          let result;
          try {
            const ready = prepared;
            result = this.database.write(
              (tx) => {
                const now = this.clock();
                const fetched = data.fetch(
                  tx,
                  identity.executor_incarnation,
                  cursor,
                  now,
                  arrived,
                  ready,
                  this.machine_id,
                  this.start_admission,
                );
                if (fetched !== null) this.end_withdrawn_runs(tx, fetched.settled, now);
                return fetched;
              },
              { changeSignal: 'silent' },
            );
          } catch (error) {
            if (!(error instanceof data.MailboxPreparationRequired)) throw error;
            await data.prepare_held_fetch(prepared, error);
            continue;
          }
          if (result === null) continue;
          if (result.high_sequence !== undefined)
            this.high = Math.max(this.high ?? 0, result.high_sequence);
          for (const turn of result.withdrawn_turns ?? []) this.start_admission?.observe(turn);
          await this.publish_settlements(result.settled);
          const remaining = deadline - performance.now() / 1000;
          if (result.reply === null) return { commands: [] };
          if (result.reply.commands.length || remaining <= 0) return result.reply;
          if (this.closed) break;
          await this.observe(
            wake.promise,
            options.signal,
            this.start_admission === null ? remaining : Math.min(remaining, 1),
          );
        } finally {
          this.poll_waits.delete(wake);
          wake.resolve(undefined);
        }
      }
      return { commands: [] };
    });
  }
  /** Requires the same authenticated, current executor identity as poll. */
  async record_results(
    identity: WireValue<'ExecutorIdentity'>,
    report: WireValue<'CommandOutcomeReport'>,
    options: { signal?: AbortSignal } = {},
  ): Promise<WireValue<'CommandOutcomeReply'>> {
    this.admit(options.signal);
    const operation = this.own(async () => {
      const { reply, settled } = this.database.write((tx) =>
        data.record(
          tx,
          identity.executor_incarnation,
          report.outcomes,
          this.clock(),
          this.machine_id,
        ),
      );
      await Promise.resolve();
      await this.publish_settlements(settled);
      return reply;
    });
    return this.observe(operation, options.signal);
  }
  has_waiter(command_id: string): boolean {
    return Boolean(this.waiters.get(command_id)?.size);
  }
  async wait_result(
    command_id: string,
    timeout_seconds: number | null = null,
    options: { signal?: AbortSignal } = {},
  ): Promise<WireValue<'CommandResult'> | null> {
    this.admit(options.signal);
    validate_wait(timeout_seconds);
    return this.own(async () => {
      const future = deferred<WireValue<'CommandResult'>>();
      const waiting = this.waiters.get(command_id) ?? new Set();
      waiting.add(future);
      this.waiters.set(command_id, waiting);
      try {
        const row = this.database.read((sql) => data.settled_row(sql, command_id));
        if (row?.result !== null && row?.result !== undefined) future.resolve(row.result);
        return await this.observe(future.promise, options.signal, timeout_seconds);
      } finally {
        waiting.delete(future);
        if (!waiting.size) this.waiters.delete(command_id);
      }
    });
  }
  /** Publish only committed rows, including work admitted by another owner before stop. */
  async publish_settlements(settlements: MailboxSettlements): Promise<void> {
    const pending: Promise<void>[] = [];
    // A listener can await another receipt in this committed batch.
    for (const [command, result] of settlements) {
      for (const future of this.waiters.get(command.command_id) ?? []) future.resolve(result);
      try {
        const work = this.settled_listener?.(command, result);
        if (work !== undefined) pending.push(work);
      } catch (error) {
        pending.push(Promise.reject(error));
        break;
      }
    }
    const failures = (await Promise.allSettled(pending)).flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    );
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(failures, 'Executor mailbox settlement publication failed.');
  }
  async withdraw_waiting(
    command_id: string,
    reason: CommandSettlementReason,
    options: { signal?: AbortSignal } = {},
  ): Promise<boolean> {
    this.admit(options.signal);
    const operation = this.own(async () => {
      const settled = this.database.write(
        (tx) => data.withdraw(tx, command_id, reason, this.clock()),
        { changeSignal: 'silent' },
      );
      await Promise.resolve();
      await this.publish_settlements(settled);
      return Boolean(settled.length);
    });
    return this.observe(operation, options.signal);
  }
  async finish_by_proof(
    command_id: string,
    outcome: WireValue<'CommandOutcome'>,
    options: { signal?: AbortSignal } = {},
  ): Promise<void> {
    this.admit(options.signal);
    const operation = this.own(async () => {
      const settled = this.database.write((tx) =>
        data.finish_by_proof(tx, command_id, outcome, this.clock()),
      );
      await Promise.resolve();
      await this.publish_settlements(settled);
    });
    return this.observe(operation, options.signal);
  }
  /**
   * The caller owns this active transaction and publishes returned settlements after commit.
   * This stateless participant remains usable after mailbox stop.
   */
  replace_incarnation_in_transaction(
    tx: TransactionSql,
    options: { replaced: string; current: string; now_ms: number; command_runs?: boolean },
  ): MailboxSettlements {
    const settled = data.replace_incarnation_in_transaction(
      tx,
      options.replaced,
      options.current,
      options.now_ms,
      this.machine_id,
      options.command_runs === true,
    );
    this.end_withdrawn_runs(tx, settled, options.now_ms);
    return settled;
  }
  /**
   * A withdrawn run command never reached a journal, so no machine will report its run. The run
   * ends here. Before the core binds its receiver, no run exists to end.
   */
  private end_withdrawn_runs(tx: TransactionSql, settled: MailboxSettlements, now: number): void {
    for (const [command] of settled) {
      const request = command.command_run_request;
      if (request == null || this.command_runs.receiver === null) continue;
      const state = tx.get<{ state: string }>(
        'SELECT state FROM executor_commands WHERE command_id=?',
        [command.command_id],
      )?.state;
      const row = read_command_run(tx, request.attempt_id);
      if (state !== 'withdrawn' || row === null || row.ended_at_ms !== null) continue;
      const detail =
        'Machine code was replaced before it took the run, so the command never started.';
      end_command_run(
        tx,
        this.machine_id,
        ended_before_start(row, 'interrupted', detail, now),
        this.command_runs,
      );
    }
  }
  /** Admitted lease settlement can still read this cursor after mailbox seal. */
  high_sequence(): MailboxCounter {
    this.high ??= this.database.read((sql) => data.high_sequence(sql, this.machine_id));
    return this.high;
  }
  private read<T>(work: (sql: ReadSql) => T): T {
    this.admit();
    return this.database.read(work);
  }
  command_row(command_id: string): MailboxRow | null {
    return this.read((sql) => data.command_row(sql, command_id, this.machine_id));
  }
  open_command_ids_of(child: WireValue<'ChildReference'>): readonly string[] {
    return this.read((sql) => data.open_command_ids_of(sql, child));
  }
  prompt_withdrawn_at_replacement(
    child: WireValue<'ChildReference'>,
    turn: MailboxCounter,
  ): WireValue<'WritePrompt'> | null {
    return this.read((sql) => data.prompt_withdrawn_at_replacement(sql, child, turn));
  }
  prompts_written_again(): readonly PromptWrittenAgain[] {
    return this.read((sql) => data.prompts_written_again(sql, this.machine_id));
  }
  late_steers_left_by_a_restart(): readonly LateSteerAfterRestart[] {
    return this.read((sql) => data.late_steers_left_by_a_restart(sql, this.machine_id));
  }
  start_of(child: WireValue<'ChildReference'>): WireValue<'ResolvedConversationStart'> | null {
    return this.read((sql) => data.start_of(sql, child));
  }
  command_for_input(command_id: string): WireValue<'ChildCommand'> | null {
    return this.read((sql) => data.command_for_input(sql, command_id, this.machine_id));
  }
  /** Stateless after stop too: the caller supplies a live SQL capability for each read. */
  stall_source(): StallSource {
    return new data.MailboxStallSource(this.machine_id);
  }
  stop(options: StopOptions): Promise<void> {
    if (!this.closed) {
      // Publish the fence and retain every first-stop promise before callbacks can reenter.
      this.closed = true;
      const pending = [...this.operations];
      this.wake_polls();
      for (const waiting of this.waiters.values())
        for (const future of waiting) future.reject(this.closed_waiter_error);
      this.waiters.clear();
      void this.drain(pending).then(this.resource_join.resolve, this.resource_join.reject);
    }
    return observe_shutdown(
      this.resource_join.promise,
      options,
      'Executor mailbox work remains unfinished at the shutdown deadline.',
    );
  }
  private async drain(first: readonly Promise<unknown>[]): Promise<void> {
    const failures = new Set<unknown>();
    const seen = new Set<Promise<unknown>>();
    let pending = first;
    while (pending.length) {
      for (const operation of pending) seen.add(operation);
      for (const result of await Promise.allSettled(pending))
        if (result.status === 'rejected' && !is_shutdown_business_cancellation(result.reason))
          failures.add(result.reason);
      pending = [...this.operations].filter((operation) => !seen.has(operation));
    }
    // Cleanup failures remain failures even when their inner error is a typed cancellation.
    for (const failure of this.cleanup_failures) failures.add(failure);
    if (failures.size) throw new AggregateError([...failures], 'Executor mailbox shutdown failed.');
  }
  settled(): Promise<void> {
    return this.resource_join.promise;
  }
}
