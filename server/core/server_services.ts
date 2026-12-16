import { resume_recipient_deliveries } from '../message_delivery/recovery.ts';
import { read_home_trial } from '../environments/updates/home_trial.ts';
import Fastify from 'fastify';
import { install_request_lifetime } from './http/lifetime.ts';
import { initialize_server_location, read_persisted_server_location } from '../server_link/data.ts';
import { install_server_link } from '../server_link/http.ts';
import { startup_move_hold } from '../server_move/hold.ts';
import { dirname, join } from 'node:path';
import { begin_startup_phase } from './startup_diagnostics.ts';
import { WriteAdmission } from '../environments/write_admission.ts';
import type { FastifyInstance, FastifyListenOptions } from 'fastify';
import { BackendPickerResources } from '../conversation/snapshot/resource_versions.ts';
import { createAreasRuntime } from '../areas.ts';
import { createApp } from '../app.ts';
import { ChatPreviews } from '../files/chat_previews.ts';
import { buildClock } from './clock.ts';
import { applicationRootFromEnvironment, type Config } from './config.ts';
import { ATTENTION_CHANGED, ChangeSignal } from './changes/index.ts';
import { createDatabase } from './database/index.ts';
import { require_application_schema } from './database/admission.ts';
import { recover_interrupted_install } from '../environments/updates/interrupted_install.ts';
import { notify_chief as notify_chief_of_integrity_faults } from '../tickets/integrity_notice.ts';
import { acquireLock } from './locks/index.ts';
import type { OwnedAreaContext } from './authority/register.ts';
import type { SqliteProcessConversationSystem } from '../conversation/system.ts';
import {
  createConversationRoutes,
  createRecordedConversationRoutes,
} from '../conversation/routes.ts';
import { createConversationSearchRoutes } from '../conversation/search/routes.ts';
import { ConversationHttpWriteScope } from '../conversation/http/writes.ts';
import { createBackendRoutes } from '../conversation/snapshot/routes.ts';
import { createDriverRoutes } from '../drivers/http/routes.ts';
import type { BackendHttpRuntime } from '../conversation/snapshot/contracts.ts';
import { create_backend_runtime } from '../conversation/snapshot/composition.ts';
import { CredentialRequestOperations } from '../credentials/requests/service.ts';
import { createCredentialRequestRoutes } from '../credentials/requests/routes.ts';
import { makeUsageService } from '../conversation/usage/composition.ts';
import { createUsageRoutes } from '../conversation/usage/routes.ts';
import { UsageAccountResources } from '../conversation/backend_usage/resource_versions.ts';
import type { RecordedUsageService } from '../conversation/usage/contracts.ts';
import { run_automatic_recovery } from '../conversation/deploy_interruptions/coordinator.ts';
import { VideoUploadService } from '../conversation/video_uploads/service.ts';
import { createVideoUploadRoutes } from '../conversation/video_uploads/routes.ts';
import { createVoiceRoutes } from '../conversation/voice_transcription/routes.ts';
import { CLEANUP_INTERVAL_SECONDS } from '../conversation/video_uploads/configuration.ts';
import { SignalPublicationCoordinator } from '../conversation/publication/coordinator.ts';
import type { EnvironmentRuntime } from '../environments/contracts.ts';
import { HttpRequestScope } from './http/lifetime.ts';
import {
  executor_link_socket_path,
  open_executor_link,
  type ExecutorLinkListener,
} from './http/executor_link.ts';
import { is_shutdown_business_cancellation } from '../conversation/shutdown.ts';
import type {
  OwnedChildProcesses,
  OwnedOneShotChildren,
  StopOptions,
  ComposedBackgroundService,
} from '../lifecycle/contracts.ts';
import {
  compose_background_services,
  dispatcher_admitted,
  reconcile_background_attention,
} from '../lifecycle/background.ts';
import type {
  ConversationCompositionContext,
  TestCompositionContext,
  ServerOptions,
} from './start.ts';
import type { HomeExecutorRegistry } from '../executor/registry.ts';
import { ServiceResources } from './service_resources.ts';
import { create_worker_supervision_runtime } from '../worker_supervision/composition.ts';
import { LocalChildCustody } from '../conversation/child_custody.ts';
import type { WorkerSupervisionRuntime } from '../worker_supervision/runtime.ts';

interface ServerLifetime {
  media_lifetime: AbortController;
  request_lifetime: HttpRequestScope;
  child_processes: OwnedChildProcesses;
  one_shot_children: OwnedOneShotChildren;
  isClosing(): boolean;
  shutdown_options(): StopOptions;
}

/** Service constructors reserve custody before any factory or asynchronous continuation. */
export class ServerServices {
  readonly worker_supervision: WorkerSupervisionRuntime;
  readonly resources = new ServiceResources();
  readonly environments = this.resources.service<EnvironmentRuntime>(
    'environment services',
    (value, stop) => value.close(stop),
    (value) => value.settled(),
  );
  readonly areas = createAreasRuntime(() =>
    this.backend.value
      ? [
          new BackendPickerResources(this.backend.value),
          new UsageAccountResources(this.backend.value),
        ]
      : [],
  );
  readonly conversationWrites = new ConversationHttpWriteScope();
  readonly recorded_usage = this.resources.service<RecordedUsageService>(
    'recorded usage',
    (value, stop) => value.stop?.(stop),
    (value) => value.settled(),
  );
  readonly background = this.resources.service<ComposedBackgroundService>(
    'background services',
    (value, stop) => value.close(stop),
    (value) => value.settled(),
  );
  readonly backend = this.resources.service<BackendHttpRuntime>(
    'backend services',
    (value, stop) => value.shutdown?.(stop),
    (value) => value.settled(),
  );
  readonly executor = this.resources.service<HomeExecutorRegistry>(
    'executor services',
    (value, stop) => value.stop(stop),
    (value) => value.settled(),
  );
  readonly core = this.resources.service<SqliteProcessConversationSystem>(
    'conversation core',
    (value, stop) => value.shutdown(stop),
    (value) => value.settled(),
  );
  readonly video = this.resources.service<VideoUploadService>(
    'video transfers',
    (value, stop) => value.drain(stop),
    (value) => value.settled(),
  );
  readonly app = this.resources.service<FastifyInstance>('HTTP server', (value) => value.close());
  readonly credentials = this.resources.service<CredentialRequestOperations>(
    'credential requests',
    (value, stop) => value.finish_operations(stop),
    (value) => value.settled(),
  );
  database: ReturnType<typeof createDatabase> | undefined;
  dispatcher: ReturnType<typeof acquireLock> = null;
  publication: SignalPublicationCoordinator | undefined;
  environmentsStarting: Promise<void> | undefined;
  video_cleanup_timer: ReturnType<typeof setInterval> | undefined;
  executor_link: ExecutorLinkListener | undefined;
  video_cleanup_work: Promise<unknown> | undefined;
  recovery: Promise<void> | undefined;
  readonly write_admission: WriteAdmission;
  private normal_work_timer: ReturnType<typeof setInterval> | undefined;
  private normal_work_release: Promise<void> | undefined;
  #ownership_current = true;
  #signalRevoked = false;
  readonly config: Config;
  readonly options: ServerOptions;
  readonly lifetime: ServerLifetime;

  constructor(config: Config, options: ServerOptions, lifetime: ServerLifetime) {
    this.config = config;
    this.options = options;
    this.lifetime = lifetime;
    // The one write gate. A conversation system that a test host supplies brings its own.
    this.write_admission =
      options.conversationSystem?.write_admission ??
      new WriteAdmission(join(dirname(config.db_path), 'update-barrier.json'));
    // Historical direct children only. Remove after every home starts this release once.
    this.worker_supervision = create_worker_supervision_runtime({
      one_shot_children: lifetime.one_shot_children,
      // An unopened database throws here, and supervision then prunes nothing.
      record_paths_in_use: () => {
        if (!this.database)
          throw new Error(
            'The database is not open, so the supervision records in use are unknown',
          );
        return new Set(
          this.database
            .read((sql) =>
              sql.all<{ supervision_record: string }>(
                "SELECT supervision_record FROM conversation_child_custody WHERE state != 'retired' AND supervision_record IS NOT NULL",
              ),
            )
            .map((row) => row.supervision_record),
        );
      },
    });
  }

  requireOwnership = (): void => {
    if (!this.#ownership_current) throw new Error('the conversation runtime is shut down');
  };
  revokeSignal = (): void => {
    if (this.#signalRevoked) return;
    this.#signalRevoked = true;
    this.publication?.invalidate('shutdown');
  };
  close_database(): void {
    this.database?.close();
    this.#ownership_current = false;
  }
  assert_startup_open(): void {
    if (this.lifetime.isClosing()) throw new Error('Server closed during startup');
  }

  async create_record() {
    this.assert_startup_open();
    const { config, options, areas } = this;
    const { media_lifetime, one_shot_children, child_processes } = this.lifetime;
    const changes = new ChangeSignal();
    const clock = buildClock(config);
    const interrupted = await recover_interrupted_install({
      database: config.db_path,
      app_root: applicationRootFromEnvironment(),
      app_sha: config.app_sha,
    });
    // The previous app is back in place. Exit, so the service manager starts it.
    if (interrupted === 'rolled_back')
      throw new Error('An interrupted update was undone; Panels restarts on the previous version');
    this.assert_startup_open();
    require_application_schema(config.db_path);
    const database = createDatabase(config.db_path, {
      commitSteps: areas.commitSteps,
      onChange: () => changes.emit(),
      onNotice: (notice) => {
        if (notice === ATTENTION_CHANGED) changes.attention.emit();
      },
    });
    this.database = database;
    initialize_server_location(database);
    const publication = new SignalPublicationCoordinator({
      database,
      require_runtime_ownership: this.requireOwnership,
    });
    this.publication = publication;
    areas.bindPublication(publication);
    const integrity_issues = areas.prepare(database, clock);
    if (!config.test_mode && (config.dispatch_enabled || config.notifications_enabled))
      this.dispatcher = acquireLock(config.dispatcher_lock_path);
    const executor =
      options.createExecutor?.({
        database,
        config,
        clock,
        changes,
        media_signal: media_lifetime.signal,
        one_shot_children,
        child_processes,
      }) ?? null;
    this.executor.own(executor ?? undefined);
    database.read((sql) => executor?.load(sql));
    const before_record: Omit<ConversationCompositionContext, 'record'> = {
      database,
      config,
      clock,
      changes,
      publication,
      require_runtime_ownership: this.requireOwnership,
      revoke_signal: this.revokeSignal,
      one_shot_children,
      child_processes,
      executor,
      write_admission: this.write_admission,
    };
    const open_runs = options.readOpenRuns?.(before_record) ?? new Map();
    await areas.prepareRecord(
      database,
      config,
      clock,
      new LocalChildCustody({
        runtime: this.worker_supervision,
        child_processes,
        one_shot_children,
      }),
      open_runs,
    );
    this.assert_startup_open();
    areas.initialize(
      database,
      config,
      clock,
      () => {
        if (dispatcher_admitted(config, this.dispatcher !== null))
          reconcile_background_attention({ database });
      },
      open_runs,
    );
    const context: ConversationCompositionContext = {
      ...before_record,
      record: areas.getRuntime(),
    };
    return { context, integrity_issues };
  }

  create_conversation(context: ConversationCompositionContext) {
    const { options, config, areas, conversationWrites } = this;
    const { database, clock, publication, one_shot_children } = context;
    const { media_lifetime } = this.lifetime;
    const core = options.createConversationCore?.(context);
    this.core.own(core);
    this.assert_startup_open();
    const credentials = core
      ? new CredentialRequestOperations({
          database,
          core,
          writes: conversationWrites,
          key_path: config.credential_key_path,
          now: () => clock.nowUnix(),
        })
      : undefined;
    this.credentials.own(credentials);
    const uploads = new VideoUploadService(database, config.db_path, {
      signal: media_lifetime.signal,
    });
    this.video.own(uploads);
    const conversation_http = core
      ? { core, record: context.record, writes: conversationWrites }
      : null;
    const backendServices =
      options.createBackendServices?.(context) ??
      create_backend_runtime({
        database,
        config,
        now: () => clock.now(),
        one_shot_children,
      });
    this.backend.own(backendServices);
    this.assert_startup_open();
    const conversationSystem = options.conversationSystem ?? core;
    const usage =
      options.createUsageService?.(context) ?? makeUsageService(config, { now: () => clock.now() });
    this.recorded_usage.own(usage);
    this.assert_startup_open();
    if (core)
      areas.bindRuntimeFacts(async (conversation_id) => ({
        running: await core.is_running(conversation_id),
        permissions: [...(await core.pending_permission_ask_ids(conversation_id))],
        inputs: [...(await core.pending_user_input_request_ids(conversation_id))],
      }));
    publication.bind_runtime((conversation_id) => core?.runtime_turn(conversation_id) ?? null);
    options.beforePublication?.(database);
    this.assert_startup_open();
    publication.initialize();
    areas.attachNavigation();
    const testContext: TestCompositionContext = {
      ...context,
      shutdown_options: this.lifetime.shutdown_options,
      core,
      conversationSystem,
      backendServices,
    };
    return {
      core,
      credentials,
      uploads,
      conversation_http,
      backendServices,
      conversationSystem,
      usage,
      testContext,
    };
  }

  async create_environments(context: TestCompositionContext) {
    const environments = await this.options.createEnvironments?.(context);
    this.environments.own(environments);
    this.assert_startup_open();
    const executor = this.executor.value;
    if (executor) {
      if (!environments?.machine_updates)
        throw new Error('Configured executor requires the invocation Mac update service.');
      executor.bind_updates(environments.machine_updates);
      if (environments.server_move_notice)
        executor.bind_server_move(environments.server_move_notice);
    }
    return environments;
  }

  create_background(context: TestCompositionContext, environments: EnvironmentRuntime | undefined) {
    const { options } = this;
    const ownedContext: OwnedAreaContext = {
      database: context.database,
      config: context.config,
      clock: context.clock,
      changes: context.changes,
      signalAuthority: context.publication,
      conversationSystem: context.conversationSystem,
      assert_database_owned: context.require_runtime_ownership,
    };
    const background = compose_background_services(ownedContext, {
      dispatcher_owned: this.dispatcher !== null,
      enable_worker_readiness: options.enableWorkerReadiness,
      before_poll: environments
        ? () => {
            const environmentHold = environments.before_worker_readiness_poll();
            const explicitHold = options.beforeWorkerReadinessPoll?.() ?? false;
            return environmentHold || explicitHold;
          }
        : options.beforeWorkerReadinessPoll,
      areaLoops: options.areaLoops,
      notificationDelivery: options.notificationDelivery,
      stallChecker: options.stallChecker,
    });
    this.background.own(background);
    return background;
  }

  async create_http(
    context: ConversationCompositionContext,
    conversation: ReturnType<ServerServices['create_conversation']>,
    environments: EnvironmentRuntime | undefined,
  ) {
    const { options, config, areas, conversationWrites } = this;
    const { database, changes, clock, publication } = context;
    const {
      core,
      credentials,
      uploads,
      conversation_http,
      backendServices,
      conversationSystem,
      usage,
      testContext,
    } = conversation;
    const { media_lifetime, request_lifetime } = this.lifetime;
    const executor = this.executor.value ?? null;
    this.assert_startup_open();
    const testAreas =
      typeof options.testAreas === 'function'
        ? options.testAreas(testContext)
        : (options.testAreas ?? []);
    this.assert_startup_open();
    const background = this.create_background(testContext, environments);
    const application_ready = begin_startup_phase('HTTP composition');
    const app = await createApp(config, {
      own_app: (created) => {
        this.app.own(created);
      },
      request_lifetime,
      database,
      changes,
      previews: areas.previews,
      chatPreviews: new ChatPreviews(this.lifetime.one_shot_children),
      uploads,
      areas: [
        ...areas.areas,
        {
          prefix: '/api/conversation',
          routes: createConversationSearchRoutes(this.lifetime.one_shot_children),
        },
        { prefix: '/api', routes: createCredentialRequestRoutes(credentials ?? null) },
        {
          prefix: '/api/conversation/usage',
          routes: createUsageRoutes({
            conversation_runtime_available: conversationSystem !== undefined,
            recorded_usage: {
              readSummary: async (input) =>
                await conversationWrites.run(() => usage.readSummary(input)),
              refreshRates: async () => await conversationWrites.run(() => usage.refreshRates()),
              finish_operations: (stop) => usage.finish_operations(stop),
              settled: () => usage.settled(),
            },
            backend_state: backendServices.backend_state,
            backend_ids: backendServices.backend_ids,
            machine_backends: backendServices.machine_backends,
            allowance_refresh: {
              backends: backendServices,
              announce: () => changes.emit(),
              run: async (operation) => await conversationWrites.run(operation),
            },
          }),
        },
        {
          prefix: '/api/conversation/video-uploads',
          routes: createVideoUploadRoutes(uploads, conversation_http),
        },
        {
          prefix: '/api/conversation',
          routes: createVoiceRoutes({ signal: media_lifetime.signal, writes: conversationWrites }),
        },
        ...(environments?.areas ?? []),
        { prefix: '/api', routes: createDriverRoutes(backendServices) },
        {
          prefix: '/api/conversation',
          routes: createBackendRoutes(backendServices, {
            available: conversationSystem !== undefined,
            writes: conversationWrites,
          }),
        },
        {
          prefix: '/api/conversation',
          routes: conversation_http
            ? createConversationRoutes(conversation_http)
            : createRecordedConversationRoutes({
                record: context.record,
                writes: this.conversationWrites,
              }),
        },
        ...testAreas,
      ],
      clock,
      signalAuthority: publication,
      conversationSystem,
      writeAdmission: this.write_admission,
      waitingScreensRoot: environments?.waiting_screens_root,
      streamCloseSink: environments?.stream_close_sink,
      executor,
      executorRoutes: environments?.executor_routes,
      httpExposure: options.httpExposure,
    });
    application_ready();
    this.app.own(app);
    this.assert_startup_open();
    if (executor) {
      if (!core) throw new Error('Configured executor requires the invocation conversation core.');
      executor.configure(core, app, this.write_admission);
    }
    core?.start_admission.configure_destinations(
      // Scripted test hosts have no executor. Normal production always needs a present machine.
      (destination) => executor?.is_present(destination) ?? config.test_mode,
    );
    const routes_ready = begin_startup_phase('HTTP routes');
    await app.ready();
    routes_ready();
    this.assert_startup_open();
    return { app, background };
  }

  start_recovery(
    context: ConversationCompositionContext,
    conversation: ReturnType<ServerServices['create_conversation']>,
    integrity_issues: ReturnType<ReturnType<typeof createAreasRuntime>['prepare']>,
  ): void {
    const { core, uploads } = conversation;
    if (!core) return;
    uploads.recover_and_cleanup();
    this.assert_startup_open();
    this.video_cleanup_timer = setInterval(() => {
      if (this.lifetime.isClosing() || this.video_cleanup_work !== undefined) return;
      this.video_cleanup_work = core.write_admission.lease('save', async (admitted) => {
        if (admitted) uploads.recover_and_cleanup();
      });
      void this.video_cleanup_work
        .catch((error) => {
          console.error('Video upload cleanup failed', error);
        })
        .finally(() => {
          this.video_cleanup_work = undefined;
        });
    }, CLEANUP_INTERVAL_SECONDS * 1000);
    this.video_cleanup_timer.unref();
    const recovery = Promise.resolve().then(async () => {
      await core.write_admission.lease('send', async (admitted) => {
        if (!admitted) return;
        await notify_chief_of_integrity_faults(
          context.database,
          core,
          context.clock,
          integrity_issues,
        );
        await core.tell_agents_of_background_tasks_lost_at_restart();
      });
      await run_automatic_recovery(core, context.database);
      // An ask that Dangerous mode claimed before the restart is answered now, or given back.
      await core.settle_permission_asks_for_dangerous_mode();
      resume_recipient_deliveries(core);
    });
    this.recovery = recovery;
    void recovery.then(
      () => {
        if (this.recovery === recovery) this.recovery = undefined;
      },
      (error) => {
        if (!is_shutdown_business_cancellation(error))
          console.error('Conversation startup recovery failed', error);
        if (this.recovery === recovery) this.recovery = undefined;
      },
    );
  }

  stop_normal_work_release(): Promise<void> | undefined {
    clearInterval(this.normal_work_timer);
    this.normal_work_timer = undefined;
    return this.normal_work_release;
  }

  async setup(): Promise<string> {
    const location = read_persisted_server_location(this.config.db_path);
    if (location?.state === 'moved') {
      const app = Fastify({ logger: false, exposeHeadRoutes: false });
      this.app.own(app);
      install_request_lifetime(app, this.lifetime.request_lifetime);
      install_server_link(app, () => location);
      return this.listen(app);
    }
    // A server inside a move starts sealed, and only the move reopens it. A server behind an
    // update marker starts sealed by its write gate.
    const move_hold = startup_move_hold(dirname(this.config.db_path));
    if (move_hold !== null) this.write_admission.close('move', 'sealed', move_hold);
    const record_ready = begin_startup_phase('record');
    const { context, integrity_issues } = await this.create_record();
    record_ready();
    const conversation_ready = begin_startup_phase('conversation');
    if (this.options.prepareConversationComposition) {
      await this.options.prepareConversationComposition(
        context,
        this.lifetime.media_lifetime.signal,
      );
      this.assert_startup_open();
    }
    const conversation = this.create_conversation(context);
    conversation_ready();
    const environments_ready = begin_startup_phase('environment composition');
    const environments = await this.create_environments(conversation.testContext);
    environments_ready();
    this.assert_startup_open();
    const { app, background } = await this.create_http(context, conversation, environments);
    this.assert_startup_open();
    await environments?.recover_update_pause?.();
    const startup_frozen = this.write_admission.writes_closed;
    if (read_home_trial(this.write_admission, this.config.app_sha)) {
      // Older installers accept the first successful health response. Prepare priority views
      // before listening, after the service selects this release and acquires its database.
      const views_ready = begin_startup_phase('active conversation views');
      await this.areas.prepareActiveViews();
      views_ready();
      this.assert_startup_open();
    }
    let normal_started = false;
    let normal_starting: Promise<void> | undefined;
    const release_normal_work = (): Promise<void> => {
      if (normal_starting) return normal_starting;
      normal_starting = Promise.resolve().then(async () => {
        if (this.lifetime.isClosing()) return;
        const executor_ready = begin_startup_phase('executor');
        await this.executor.value?.start();
        executor_ready();
        this.assert_startup_open();
        this.areas.startRecordReplay(this.write_admission);
        this.assert_startup_open();
        const navigation_ready = begin_startup_phase('navigation');
        await this.areas.startNavigationServices();
        navigation_ready();
        this.assert_startup_open();
        this.start_recovery(context, conversation, integrity_issues);
        this.environmentsStarting = Promise.resolve().then(() => {
          if (!this.lifetime.isClosing()) return environments?.start();
        });
        const environments_started = begin_startup_phase('environment services');
        await this.environmentsStarting;
        environments_started();
        this.assert_startup_open();
        if (conversation.core && !this.config.test_mode) {
          const janitor_ready = begin_startup_phase('idle child janitor');
          await conversation.core.start_idle_child_janitor();
          janitor_ready();
          this.assert_startup_open();
        }
        const background_ready = begin_startup_phase('background services');
        await background.start();
        background_ready();
        this.assert_startup_open();
        normal_started = true;
      });
      return normal_starting;
    };
    const previews_ready = begin_startup_phase('previews');
    await this.areas.startPreviewServices();
    previews_ready();
    this.assert_startup_open();
    if (!startup_frozen) await release_normal_work();
    let next_probe = 0;
    this.normal_work_timer = setInterval(() => {
      if (this.lifetime.isClosing() || this.normal_work_release) return;
      // External installer writes have no application change signal. Probe retained
      // ownership again even when the attempt and marker files do not change.
      const now = performance.now();
      if (this.write_admission.writes_closed && now < next_probe) return;
      next_probe = now + 2000;
      this.normal_work_release = Promise.resolve()
        .then(async () => {
          // The installer removes its marker at its end, and that reopens the gate.
          this.write_admission.refresh();
          if (this.write_admission.writes_closed) await environments?.recover_update_pause?.();
          if (this.write_admission.writes_closed || this.lifetime.isClosing()) return;
          // Producer startup is one-shot, including a rejected partial start. Orphan
          // recovery remains retryable, but cannot repeatedly await that rejection.
          if (!normal_started && normal_starting === undefined) await release_normal_work();
        })
        .catch((error: unknown) => {
          console.error('Normal work could not resume after the update trial', error);
        })
        .finally(() => {
          this.normal_work_release = undefined;
        });
    }, 250);
    this.normal_work_timer.unref();
    return this.listen(app);
  }

  private async listen(app: FastifyInstance): Promise<string> {
    const inherited =
      this.options.listenerFd ??
      (this.options.httpExposure ? undefined : process.env.PLAN_SERVER_LISTENER_FD);
    const listening = begin_startup_phase('HTTP listener');
    let address: string;
    if (inherited !== undefined) {
      const fd = Number(inherited);
      if (!Number.isInteger(fd) || fd < 0) throw new Error('invalid HTTP listener descriptor');
      address = await app.listen({ fd } as FastifyListenOptions & { fd: number });
    } else address = await app.listen({ host: '127.0.0.1', port: this.config.port });
    const link =
      this.options.httpExposure?.executorTransport === false
        ? undefined
        : await open_executor_link(app.server, executor_link_socket_path(this.config.db_path));
    this.executor_link = link ?? undefined;
    // The 'HTTP listener' stop closes a published link; a stop that already ran needs this one.
    if (this.lifetime.isClosing()) link?.close();
    listening();
    return address;
  }
}
