/** Local presence and the independently scheduled lease to the VPS. */
import type { SimulatorClones } from '../simulators/clones.ts';
import { setTimeout as sleep } from 'node:timers/promises';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  observe_shutdown,
  is_shutdown_business_cancellation,
} from '../../../conversation/shutdown.ts';
import { ServerLifecycleError } from '../../../lifecycle/contracts.ts';
import type { StopOptions } from '../../../lifecycle/contracts.ts';
import type {
  JsonObject,
  ExecutorIdentity,
  ExecutorRefusal,
  LeaseRequest,
  MacLocalStatus,
  MacUpdateCheck,
  ServerMoveNotice,
  WorkingTurn,
  WorkerCleanupUncertainty,
} from '../../wire.generated.ts';
import type { AsyncCommandJournal } from '../storage/journal_contracts.ts';
import type { OutboxStore } from '../storage/outbox.ts';
import {
  LEASE_INTERVAL_SECONDS,
  MAX_LEASE_WAITING_CONVERSATIONS,
  MAX_WORKSPACE_STATE_IDS,
} from '../configuration.ts';
import { TICKET_ID_PATTERN, type WorkspaceState } from '../../../ticket_workspaces/contracts.ts';
import { LOGS_DIRECTORY } from '../../../agent_homes/agent_home.ts';
import type { MachineHttpClient } from './http.ts';
import { failure_detail } from '../failure_detail.ts';
import { ConnectionDiagnostics } from './diagnostics.ts';

const WORKSPACE_CLEANUP_INTERVAL_SECONDS = 600;
/** How long one answer about the listed folders stands while the list stays the same. */
const WORKSPACE_STATES_READ_INTERVAL_SECONDS = 60;

/**
 * Every Ticket folder on this disk that cleanup can still act on. In the server's own Ticket
 * folder, the folders of other machines' Tickets hold only served files. The server answers for
 * them once their Ticket ends. A folder that holds exactly `logs` is left out: cleanup keeps it
 * whatever its state says (`only logs remain` in ticket_workspaces/filesystem/retirement.ts), so
 * asking the home about it costs bytes and decides nothing. The list is read from disk on every
 * pass, so a folder that gains any file is listed again.
 */
async function local_workspace_ticket_ids(root: string): Promise<string[]> {
  let names: string[];
  try {
    const status = await lstat(root);
    if (!status.isDirectory() || status.isSymbolicLink()) return [];
    names = await readdir(root);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return [];
    throw error;
  }
  const owners = new Set<string>();
  const pattern = new RegExp(`^(${TICKET_ID_PATTERN})(?:-|$)`);
  for (const name of names) {
    const match = pattern.exec(name);
    if (!match) continue;
    try {
      const status = await lstat(join(root, name));
      if (!status.isDirectory() || status.isSymbolicLink()) continue;
      // The same exact test as the cleanup: one entry, named logs. A folder that cannot be
      // read stays listed, as cleanup decides about it folder by folder.
      const entries = await readdir(join(root, name)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') throw error;
        return null;
      });
      if (entries?.join('/') === LOGS_DIRECTORY) continue;
      owners.add(match[1]!);
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
    }
  }
  return [...owners].sort();
}

export class MachinePresence {
  readonly identity: ExecutorIdentity;
  readonly process_id: number;
  readonly now: () => number;
  private readonly outbox_delivery: (() => JsonObject) | undefined;
  lease_accepted_at_mac_ms: number | null = null;
  last_lease_failure: string | null = null;
  refusal: ExecutorRefusal | null = null;
  going_to_sleep = false;
  private accepted_lease = false;
  agent_started_turns = false;
  native_timers = false;
  constructor(
    identity: ExecutorIdentity,
    now = Date.now,
    process_id = process.pid,
    outbox_delivery?: () => JsonObject,
  ) {
    this.identity = identity;
    this.now = now;
    this.process_id = process_id;
    this.outbox_delivery = outbox_delivery;
  }
  leased(): boolean {
    return this.accepted_lease;
  }
  accepted(agent_started_turns = false, native_timers = false): void {
    this.agent_started_turns = agent_started_turns;
    this.native_timers = native_timers;
    this.accepted_lease = true;
    this.lease_accepted_at_mac_ms = this.now();
    this.last_lease_failure = null;
    this.refusal = null;
  }
  failed(failure: string, refusal: ExecutorRefusal | null = null): void {
    this.accepted_lease = false;
    this.agent_started_turns = false;
    this.native_timers = false;
    this.last_lease_failure = failure;
    if (refusal !== null) this.refusal = refusal;
  }
  status(admission_stopped: boolean): MacLocalStatus {
    return {
      identity: this.identity,
      process_id: this.process_id,
      lease_accepted_at_mac_ms: this.lease_accepted_at_mac_ms,
      last_lease_failure: this.last_lease_failure,
      refusal: this.refusal,
      admission_stopped,
      going_to_sleep: this.going_to_sleep,
      ...(this.outbox_delivery ? { outbox_delivery: this.outbox_delivery() } : {}),
    };
  }
}
export interface MachineLeaseOptions {
  readonly simulators?: Pick<SimulatorClones, 'ticket_ids' | 'public_key'>;
  readonly client: Pick<MachineHttpClient, 'lease' | 'workspace_states'>;
  readonly workspace_root: string;
  readonly presence: MachinePresence;
  /** The driver kinds this machine runs, advertised on every lease. */
  readonly driver_kinds: readonly string[];
  readonly outbox: Pick<OutboxStore, 'pending_count' | 'pending_conversations' | 'oldest_age_ms'>;
  readonly journal: Pick<AsyncCommandJournal, 'poll_cursor' | 'lower_poll_cursor'>;
  readonly runner: {
    readonly admission_stopped: boolean;
    readonly cleanup_uncertainties: readonly WorkerCleanupUncertainty[];
    readonly legacy_cleanup_notice: string | null;
    working_turns(): readonly WorkingTurn[];
    refresh_worker_cleanup(): Promise<void>;
    cleanup_workspaces(states: readonly WorkspaceState[], now: number): Promise<void>;
    seal(): void;
  };
  readonly updates: { offer(update: MacUpdateCheck): void };
  /** Each accepted lease hands its server move notice, or null, to the move runner. */
  readonly server_move?: { notice(notice: ServerMoveNotice | null): void };
  /** After each accepted lease, so the host can follow a server address that changed. */
  readonly after_lease?: () => void;
  readonly replaced: () => void;
  readonly on_failure: (error: unknown) => void;
  readonly warn: (message: string) => void;
}
export class MachineLeaseLoop {
  private readonly options: MachineLeaseOptions;
  private readonly diagnostics: ConnectionDiagnostics;
  private readonly cancellation = new AbortController();
  private task: Promise<void> | undefined;
  private lease: Promise<boolean> | undefined;
  private workspace_cleanup: Promise<void> | undefined;
  private next_workspace_cleanup = 0;
  private workspace_lifecycle: string | undefined;
  /** The home's last answer for the listed folders, kept for one read interval. */
  private workspace_states:
    { ids: string; states: WorkspaceState[]; at_vps_ms: number; read_at: number } | undefined;
  private closed = false;
  constructor(options: MachineLeaseOptions) {
    this.options = options;
    this.diagnostics = new ConnectionDiagnostics(options.warn);
  }
  private request(): LeaseRequest {
    const { outbox, runner, presence } = this.options;
    const waiting = outbox.pending_conversations();
    return {
      identity: presence.identity,
      process_id: presence.process_id,
      mac_wall_clock_ms: presence.now(),
      queue_depth: outbox.pending_count(),
      oldest_item_age_ms: outbox.oldest_age_ms(),
      waiting_conversations: waiting
        .slice(0, MAX_LEASE_WAITING_CONVERSATIONS)
        .map(([conversation_id, oldest]) => ({
          conversation_id,
          oldest_sequence: oldest,
        })),
      waiting_conversations_truncated: waiting.length > MAX_LEASE_WAITING_CONVERSATIONS,
      working_turns: [...runner.working_turns()],
      admission_stopped: runner.admission_stopped,
      going_to_sleep: presence.going_to_sleep,
      cleanup_uncertainties: [...runner.cleanup_uncertainties],
      legacy_cleanup_notice: runner.legacy_cleanup_notice,
      driver_kinds: [...this.options.driver_kinds],
      backend_controls: true,
      recorded_usage: true,
      ticket_previews: true,
      prepare_steer_files: true,
      manager_workspace_handoff: true,
      ...(this.options.simulators
        ? { simulator_public_key: this.options.simulators.public_key }
        : {}),
    };
  }
  lease_once(): Promise<boolean> {
    if (this.closed) return Promise.reject(new ServerLifecycleError('Mac lease loop is stopped.'));
    if (!this.lease) {
      this.lease = this.exchange();
      void this.lease.then(
        () => {
          this.lease = undefined;
        },
        () => {
          this.lease = undefined;
        },
      );
    }
    return this.lease;
  }
  private async exchange(): Promise<boolean> {
    const { client, journal, runner, presence, updates, warn } = this.options;
    let cursor: number | null = null;
    try {
      cursor = await journal.poll_cursor();
    } catch (error) {
      warn(`Command cursor unavailable: ${failure_detail(error)}`);
    }
    this.cancellation.signal.throwIfAborted();
    let reply;
    try {
      reply = await client.lease(this.request(), this.cancellation.signal);
    } catch (error) {
      this.cancellation.signal.throwIfAborted();
      presence.failed(failure_detail(error));
      this.diagnostics.report(error, 'lease');
      return true;
    }
    this.cancellation.signal.throwIfAborted();
    if ('error' in reply) {
      const code = typeof reply.error.code === 'string' ? reply.error.code : 'unknown';
      presence.failed(`Lease refused: ${code}`, reply.refusal);
      if (code === 'executor_incarnation_not_current') {
        runner.seal();
        this.options.replaced();
        return false;
      }
      if (reply.update !== null) updates.offer(reply.update);
      return true;
    }
    presence.accepted(reply.agent_started_turns === true, reply.native_timers === true);
    updates.offer(reply.update);
    this.options.after_lease?.();
    this.options.server_move?.notice(reply.server_move ?? null);
    this.schedule_workspace_cleanup();
    try {
      if (cursor !== null) await journal.lower_poll_cursor(reply.mailbox_high_sequence, cursor);
    } catch (error) {
      warn(`Lease cursor update failed: ${failure_detail(error)}`);
    }
    return true;
  }
  private schedule_workspace_cleanup(): void {
    if (this.closed || this.workspace_cleanup !== undefined) return;
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    this.workspace_cleanup = promise;
    void promise.then(
      () => {
        if (this.workspace_cleanup === promise) this.workspace_cleanup = undefined;
      },
      () => {
        if (this.workspace_cleanup === promise) this.workspace_cleanup = undefined;
      },
    );
    try {
      resolve(this.cleanup_workspaces());
    } catch (error) {
      reject(error);
    }
  }
  private async cleanup_workspaces(): Promise<void> {
    const { runner, client, workspace_root, warn } = this.options;
    const signal = this.cancellation.signal;
    try {
      const folders = await local_workspace_ticket_ids(workspace_root);
      const clones = await this.options.simulators?.ticket_ids();
      const ids = clones?.length ? [...new Set([...folders, ...clones])].sort() : folders;
      signal.throwIfAborted();
      // The home is asked at most once a minute while the listed folders stay the same, and at
      // once when the list changes. A kept answer only lets a pass skip: before cleanup acts, it
      // reads fresh states, so it never acts on an answer older than this pass.
      const listed = JSON.stringify(ids);
      const read_states = async () => {
        this.workspace_states = undefined;
        const read_at = performance.now() / 1000;
        const states: WorkspaceState[] = [];
        // With no folder to ask about, no read: the pass then times only local mirror and npm
        // cache files against their own modification times, so the local clock serves.
        let at_vps_ms = ids.length === 0 ? Date.now() : Infinity;
        for (let offset = 0; offset < ids.length; offset += MAX_WORKSPACE_STATE_IDS) {
          const reply = await client.workspace_states(
            ids.slice(offset, offset + MAX_WORKSPACE_STATE_IDS),
            signal,
          );
          signal.throwIfAborted();
          states.push(...reply.states);
          at_vps_ms = Math.min(at_vps_ms, reply.at_vps_ms);
        }
        this.workspace_states = { ids: listed, states, at_vps_ms, read_at };
        return { states, at_vps_ms };
      };
      const lifecycle_of = (states: readonly WorkspaceState[]) =>
        JSON.stringify([ids, [...states].sort((a, b) => a.ticket_id.localeCompare(b.ticket_id))]);
      const kept = this.workspace_states;
      const reuse =
        kept !== undefined &&
        kept.ids === listed &&
        performance.now() / 1000 < kept.read_at + WORKSPACE_STATES_READ_INTERVAL_SECONDS;
      let { states, at_vps_ms } = reuse && kept ? kept : await read_states();
      if (
        lifecycle_of(states) === this.workspace_lifecycle &&
        performance.now() / 1000 < this.next_workspace_cleanup
      )
        return;
      if (reuse) ({ states, at_vps_ms } = await read_states());
      const lifecycle = lifecycle_of(states);
      await runner.refresh_worker_cleanup();
      signal.throwIfAborted();
      await runner.cleanup_workspaces(states, Math.floor(at_vps_ms / 1000));
      this.workspace_lifecycle = lifecycle;
      this.next_workspace_cleanup = performance.now() / 1000 + WORKSPACE_CLEANUP_INTERVAL_SECONDS;
    } catch (error) {
      if (!(signal.aborted && is_shutdown_business_cancellation(error)))
        warn(`Ticket workspace cleanup failed: ${failure_detail(error)}`);
    }
  }
  start(): void {
    if (this.closed) throw new ServerLifecycleError('Mac lease loop is stopped.');
    if (this.task) return;
    this.task = this.run();
    void this.task.catch(this.options.on_failure);
  }
  private async run(): Promise<void> {
    try {
      while (!this.closed) {
        const started = performance.now();
        if (!(await this.lease_once())) return;
        if (this.closed) return;
        await sleep(
          Math.max(0, started + LEASE_INTERVAL_SECONDS * 1000 - performance.now()),
          undefined,
          { signal: this.cancellation.signal },
        ).catch((error: unknown) => {
          if (
            this.cancellation.signal.aborted &&
            error instanceof Error &&
            error.name === 'AbortError' &&
            error.cause === this.cancellation.signal.reason
          )
            throw this.cancellation.signal.reason;
          throw error;
        });
      }
    } catch (error) {
      if (!this.cancellation.signal.aborted || !is_shutdown_business_cancellation(error))
        throw error;
    }
  }
  stop(options: StopOptions): Promise<void> {
    this.closed = true;
    this.cancellation.abort();
    return observe_shutdown(this.settled(), options, 'Mac lease loop remains unfinished.');
  }
  async settled(): Promise<void> {
    const results = await Promise.allSettled([this.task, this.lease]);
    results.push(...(await Promise.allSettled([this.workspace_cleanup])));
    const failures = new Set<unknown>();
    for (const result of results) {
      if (result.status === 'fulfilled') continue;
      if (this.cancellation.signal.aborted && is_shutdown_business_cancellation(result.reason))
        continue;
      failures.add(result.reason);
    }
    if (failures.size === 1) throw [...failures][0];
    if (failures.size) throw new AggregateError(failures, 'Mac lease loop failed.');
  }
}
