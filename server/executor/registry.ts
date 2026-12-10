import type { WorkMoveOwner, WorkMoveProof } from '../work_moves/contracts.ts';
import { HttpError } from '../core/http/errors.ts';
/** One executor owner per destination, shared by startup adoption and new work. */
import type { FastifyInstance } from 'fastify';
import type {
  BackendChildFactory,
  BackendEventSink,
  ChildReference,
  RetainedBackendChildFactory,
  RetainedBackendRun,
} from '../conversation/backends/contracts.ts';
import { BackendSpawnFailed } from '../conversation/backends/contracts.ts';
import type { RemoteCatalogSource } from '../conversation/model_resolution/contracts.ts';
import { retained_open_runs } from '../conversation/runtime/remote.ts';
import { observe_shutdown } from '../conversation/shutdown.ts';
import type { SqliteProcessConversationSystem } from '../conversation/system.ts';
import type { Clock } from '../core/clock.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { WriteAdmission } from '../environments/write_admission.ts';
import type { MachineUpdateServiceContract } from '../environments/updates/machine/contracts.ts';
import { ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { ServerLifecycleError } from '../lifecycle/contracts.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';
import type { StallSource } from '../stalls/contracts.ts';
import type { CleanupResult } from '../worker_supervision/contracts.ts';
import { cleanup_result } from '../worker_supervision/inspection.ts';
import { conversation_machine_id } from '../machines/conversation_machine.ts';
import type { MachineRemoteChild } from './home_remote_child.ts';
import { HomeExecutor } from './home_transport.ts';
import type { MachineBackendControls } from './backend_control_relay.ts';
import type { HomeExecutorOptions } from './home_transport.ts';
import type {
  CommandRunRequest,
  CommandRunStopRequest,
  PreviewRequest,
  ServerMoveNotice,
} from './wire.generated.ts';
import { CommandRunReceiverSlot } from '../command_runs/home.ts';
import { CommandRunRefused } from '../command_runs/contracts.ts';
import type { CommandRunReceiver } from '../command_runs/contracts.ts';
import type { PreviewMachine } from '../previews/remote.ts';
import { PreviewError } from '../previews/contracts.ts';
import { PREVIEW_REGISTRATION_LIMIT_SECONDS } from './configuration.ts';

declare module 'fastify' {
  interface FastifyInstance {
    executor_registry?: HomeExecutorRegistry | null;
  }
}

export class HomeExecutorRegistry {
  readonly db_path: string;
  private readonly database: Database;
  private readonly clock: Clock;
  private readonly options: HomeExecutorOptions;
  private readonly original_enabled: boolean;
  private readonly owners = new Map<string, HomeExecutor>();
  /** Includes an endpoint whose asynchronous start did not finish. */
  private readonly owned = new Set<HomeExecutor>();
  readonly command_runs = new CommandRunReceiverSlot();
  private readonly pending = new Map<string, Promise<HomeExecutor>>();
  private configuration:
    | {
        core: SqliteProcessConversationSystem;
        app: FastifyInstance;
        admission: WriteAdmission | undefined;
      }
    | undefined;
  private updates: MachineUpdateServiceContract | undefined;
  private server_move_notice: ((machine_id: string) => ServerMoveNotice | null) | undefined;
  private started = false;
  private starting: Promise<void> | undefined;
  private closed = false;
  private actual_stop: Promise<void> | undefined;
  private readonly completion = Promise.withResolvers<void>();

  constructor(
    database: Database,
    clock: Clock,
    options: HomeExecutorOptions & { readonly original_enabled?: boolean },
  ) {
    this.database = database;
    this.clock = clock;
    this.options = options;
    this.db_path = options.db_path;
    this.original_enabled = options.original_enabled ?? false;
    void this.completion.promise.catch(() => {});
  }

  private admit(): void {
    if (this.closed) throw new ServerLifecycleError('Executor registry is closed.');
  }

  private new_owner(machine_id: string): HomeExecutor {
    const owner = new HomeExecutor(this.database, this.clock, { ...this.options, machine_id });
    owner.inbox.command_runs = this.command_runs;
    owner.mailbox.command_runs = this.command_runs;
    this.owned.add(owner);
    const configuration = this.configuration;
    if (configuration)
      owner.configure(configuration.core, configuration.app, configuration.admission);
    if (this.updates) this.bind_owner_updates(owner, this.updates);
    if (this.server_move_notice) this.bind_owner_server_move(owner, this.server_move_notice);
    return owner;
  }

  /** Run after schema admission and before retained turns enter reconciliation. */
  load(sql: ReadSql): void {
    this.admit();
    for (const { machine_id } of sql.all<{ machine_id: string }>(
      'SELECT machine_id FROM machine_executor_credentials WHERE credential_sha256 IS NOT NULL OR (machine_id=? AND ?)',
      [ORIGINAL_MAC_MACHINE_ID, this.original_enabled ? 1 : 0],
    )) {
      if (!this.owners.has(machine_id)) this.owners.set(machine_id, this.new_owner(machine_id));
    }
  }

  get(machine_id: string): HomeExecutor | null {
    return this.owners.get(machine_id) ?? null;
  }

  ensure(machine_id: string): Promise<HomeExecutor> {
    this.admit();
    const pending = this.pending.get(machine_id);
    if (pending) return pending;
    const existing = this.get(machine_id);
    if (existing) return Promise.resolve(existing);
    const creation = Promise.resolve().then(async () => {
      this.admit();
      const registered = this.database.read((sql) =>
        sql.get('SELECT 1 FROM machine_executor_credentials WHERE machine_id=?', [machine_id]),
      );
      if (!registered) throw new Error('Unknown executor destination');
      const owner = this.new_owner(machine_id);
      if (this.started) await owner.start();
      this.admit();
      this.owners.set(machine_id, owner);
      return owner;
    });
    this.pending.set(machine_id, creation);
    void creation.then(
      () => this.pending.delete(machine_id),
      () => this.pending.delete(machine_id),
    );
    return creation;
  }

  async work_move_source(machine_id: string, owner: WorkMoveOwner): Promise<WorkMoveProof> {
    this.admit();
    const endpoint = this.get(machine_id);
    if (!endpoint?.presence.is_present())
      throw new HttpError(503, 'The source machine is unavailable.');
    if (endpoint.presence.current_identity()?.supports_work_moves !== true)
      throw new HttpError(503, 'Update source machine code before a work move.');
    const command = await endpoint.mailbox.put_work_move_request({
      owner_kind: owner.kind,
      owner_id: owner.kind === 'chief' ? 'chief' : owner.id,
    });
    try {
      const result = await endpoint.mailbox.wait_result(command.command_id, 60);
      const answer = result?.work_move_result;
      if (!answer) throw new HttpError(503, 'The source machine did not answer.');
      if (answer.error || !answer.proof)
        throw new HttpError(409, answer.error ?? 'The source machine could not verify its work.');
      return answer.proof;
    } finally {
      await endpoint.mailbox.withdraw_waiting(command.command_id, 'delivery_withdrawn');
    }
  }

  preview_machine(machine_id: string): PreviewMachine {
    this.admit();
    const endpoint = this.get(machine_id);
    const identity = endpoint?.presence.current_identity() ?? null;
    if (!endpoint || identity === null || !endpoint.presence.is_present())
      throw new PreviewError("The Ticket's machine is away.", 503);
    if (!endpoint.presence.supports_ticket_previews())
      throw new PreviewError("Update the Ticket's machine code before a preview.", 503);
    return {
      machine_id,
      incarnation: identity.executor_incarnation,
      protocol: String(identity.protocol_version),
      require_current: () => endpoint.check_preview_current(identity),
    };
  }

  async register_preview(machine_id: string, request: PreviewRequest): Promise<void> {
    this.preview_machine(machine_id);
    const endpoint = this.get(machine_id)!;
    const command = await endpoint.mailbox.put_preview_request(request);
    try {
      const result = await endpoint.mailbox.wait_result(
        command.command_id,
        PREVIEW_REGISTRATION_LIMIT_SECONDS,
      );
      const answer = result?.preview_result;
      if (!answer) throw new PreviewError("The Ticket's machine did not answer.", 503);
      if (answer.error !== null) throw new PreviewError(answer.error);
    } finally {
      await endpoint.mailbox.withdraw_waiting(command.command_id, 'delivery_withdrawn');
    }
  }

  /** "Command stages in the core" binds the one receiver of every machine's run results. */
  bind_command_run_receiver(receiver: CommandRunReceiver): void {
    this.admit();
    this.command_runs.receiver = receiver;
  }
  /**
   * Puts a run in its machine's mailbox. A machine that is away gets it when it returns. A
   * machine whose code predates command runs is refused, and its other work goes on.
   */
  async send_command_run(
    machine_id: string,
    request: CommandRunRequest,
    options: { in_transaction?: (tx: TransactionSql) => void } = {},
  ): Promise<void> {
    this.admit();
    const endpoint = this.get(machine_id);
    if (!endpoint || endpoint.presence.current_identity() === null)
      throw new CommandRunRefused('machine_unknown', "The Ticket's machine has not connected.");
    if (!endpoint.presence.supports_command_runs())
      throw new CommandRunRefused(
        'update_machine_code',
        "Update the Ticket's machine code before a command run.",
      );
    await endpoint.mailbox.put_command_run(request, options);
  }
  /** Stops a run, as a stop of an agent turn does. A run that already ended needs nothing. */
  async stop_command_run(machine_id: string, request: CommandRunStopRequest): Promise<void> {
    this.admit();
    const endpoint = this.get(machine_id);
    if (!endpoint)
      throw new CommandRunRefused('machine_unknown', "The Ticket's machine has not connected.");
    await endpoint.mailbox.put_command_run_stop(request);
  }

  configure(
    core: SqliteProcessConversationSystem,
    app: FastifyInstance,
    admission?: WriteAdmission,
  ): void {
    this.admit();
    this.configuration = { core, app, admission };
    for (const owner of this.owned) owner.configure(core, app, admission);
    core.configure_worker_cleanup_recheck((source, ticket_id) =>
      this.recheck_cleanup(source, ticket_id),
    );
  }

  bind_updates(service: MachineUpdateServiceContract): void {
    this.admit();
    this.updates = service;
    for (const owner of this.owned) this.bind_owner_updates(owner, service);
  }

  private bind_owner_updates(owner: HomeExecutor, service: MachineUpdateServiceContract): void {
    owner.bind_updates(service.for_machine(owner.machine_id));
    // Authentication can change the persisted platform after this endpoint loads.
    owner.presence.update_check = () => service.for_machine(owner.machine_id).check();
  }

  /** Each lease reply to a move's target machine names the move. */
  bind_server_move(notice: (machine_id: string) => ServerMoveNotice | null): void {
    this.admit();
    this.server_move_notice = notice;
    for (const owner of this.owned) this.bind_owner_server_move(owner, notice);
  }

  private bind_owner_server_move(
    owner: HomeExecutor,
    notice: (machine_id: string) => ServerMoveNotice | null,
  ): void {
    owner.presence.server_move_notice = () => notice(owner.machine_id);
  }

  update_service_for(machine_id: string): MachineUpdateServiceContract | null {
    return this.updates?.for_machine(machine_id) ?? null;
  }

  start(): Promise<void> {
    this.admit();
    if (!this.starting) {
      // Later ensures start their endpoint before they publish it in the registry.
      this.started = true;
      this.starting = Promise.all([...this.owners.values()].map((owner) => owner.start())).then(
        () => {},
      );
    }
    return this.starting;
  }

  stop(options: StopOptions): Promise<void> {
    if (!this.actual_stop) {
      this.closed = true;
      this.actual_stop = this.completion.promise;
      const owners = [...this.owned];
      // Each endpoint retains its actual work after its deadline observer expires.
      for (const owner of owners) void owner.stop(options).catch(() => {});
      const pending = [...this.pending.values(), ...(this.starting ? [this.starting] : [])];
      const drain = Promise.allSettled(pending).then(async () => {
        const results = await Promise.allSettled(owners.map((owner) => owner.settled()));
        const failures = results.flatMap((result) =>
          result.status === 'rejected' ? [result.reason] : [],
        );
        if (failures.length)
          throw new AggregateError(failures, 'Executor registry shutdown failed.');
      });
      void drain.then(this.completion.resolve, this.completion.reject);
    }
    return observe_shutdown(
      this.completion.promise,
      options,
      'Executor registry work remains unfinished at the shutdown deadline.',
    );
  }

  settled(): Promise<void> {
    return this.completion.promise;
  }

  is_present(machine_id: string): boolean {
    return this.get(machine_id)?.presence.is_present() ?? false;
  }

  catalog_for(machine_id: string): RemoteCatalogSource | null {
    return this.get(machine_id)?.catalog ?? null;
  }

  backend_controls_for(machine_id: string): MachineBackendControls | null {
    return this.get(machine_id)?.backend_controls ?? null;
  }

  stall_sources(): readonly StallSource[] {
    return [...this.owners].flatMap(([machine_id, owner]) =>
      owner.stall_sources().map((source) => ({
        tracked_waits: (sql: ReadSql, now_ms: number) =>
          source.tracked_waits(sql, now_ms).map((wait) => ({ ...wait, machine_id })),
      })),
    );
  }

  retained_runs(): readonly RetainedBackendRun[] {
    return [...this.owners.values()].flatMap((owner) => owner.runs.retained_runs());
  }

  open_runs() {
    const factory = this.as_factory();
    return retained_open_runs([factory]);
  }

  private owner_of(source: ChildReference, ticket_id: string | null = null): HomeExecutor | null {
    const row = this.database.read((sql) =>
      sql.get<{ machine_id: string }>(
        "SELECT i.machine_id FROM executor_incarnations i JOIN executor_child_assignments a USING(executor_incarnation) WHERE i.executor_incarnation=? AND a.child_id=? AND a.conversation_id=? AND (? IS NULL OR (a.principal_kind='ticket' AND a.principal_id=?))",
        [
          source.executor_incarnation,
          source.child_id,
          source.conversation_id,
          ticket_id,
          ticket_id,
        ],
      ),
    );
    return row ? this.get(row.machine_id) : null;
  }

  recover(
    reference: ChildReference,
    options: { event_sink?: BackendEventSink | null } = {},
  ): MachineRemoteChild | null {
    return this.owner_of(reference)?.runs.recover(reference, options) ?? null;
  }

  async recheck_cleanup(source: ChildReference, ticket_id: string): Promise<CleanupResult> {
    this.admit();
    const owner = this.owner_of(source, ticket_id);
    return owner === null
      ? cleanup_result(false, 'The retained Worker source has no executor assignment')
      : owner.runs.recheck_cleanup(source, ticket_id);
  }

  create(options: Parameters<BackendChildFactory>[0]): MachineRemoteChild {
    this.admit();
    const machine_id = this.database.read((sql) =>
      conversation_machine_id(sql, options.resolved_start.conversation_id),
    );
    const owner = machine_id === null ? null : this.get(machine_id);
    if (!owner) throw new BackendSpawnFailed("The conversation's machine code is unavailable");
    return owner.runs.create(options);
  }

  as_factory(): RetainedBackendChildFactory {
    return Object.assign((options: Parameters<BackendChildFactory>[0]) => this.create(options), {
      recover: this.recover.bind(this),
      retained_runs: this.retained_runs.bind(this),
    });
  }
}
