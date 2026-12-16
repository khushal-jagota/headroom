/** Final production switches, with one fresh composition closure for EVERY invocation. */
import { startServer } from '../core/start.ts';
import type { ConversationCompositionContext, StartedServer } from '../core/start.ts';
import { read_dangerous_mode } from '../dangerous_mode/data.ts';
import { HomeExecutorRegistry } from '../executor/registry.ts';
import { now_ms } from '../executor/clock.ts';
import { close_run_and_record_machine_process_interruption } from '../executor/interruption_coordinator.ts';
import { close_machine_interruption_of_turn } from '../conversation/deploy_interruptions/data.ts';
import { recover_conversations } from '../conversation/deploy_interruptions/coordinator.ts';
import { SqliteProcessConversationSystem } from '../conversation/system.ts';
import { PromptDeliveryMode } from '../conversation/contracts.ts';
import type { ConversationCoreOptions } from '../conversation/runtime/contracts.ts';
import type { Database } from '../core/database/contracts.ts';
import { ConversationMessageFiles } from '../conversation/record/message_files.ts';
import { BackendStateStore } from '../conversation/backend_state.ts';
import { createEnvironmentRuntime } from '../environments/runtime.ts';
import type {
  ProductionEnvironmentFactory,
  ProductionEnvironmentDependencies,
} from '../environments/production_contracts.ts';
import { production_notification_delivery, production_stall_checker } from './background.ts';
import { remember_ticket_choice } from '../runtime/conversation_start.ts';
import { WAITS } from '../stalls/registry.ts';
import {
  compose_production_backends,
  require_backend_bindings,
  prepare_machine_backends,
} from './production_bindings.ts';
import { driver_transcript_sources } from '../conversation/usage/driverTranscriptSources.ts';
import type { UsageTranscriptSource } from '../conversation/usage/contracts.ts';
import type { ProductionBackendBindings } from './production_bindings.ts';
import type { ShutdownCompletion } from './contracts.ts';
import { makeUsageService } from '../conversation/usage/composition.ts';

export interface ProductionServerDependencies {
  readonly backends: Partial<ProductionBackendBindings>;
  readonly environments: {
    readonly factory: ProductionEnvironmentFactory;
    readonly dependencies: Omit<ProductionEnvironmentDependencies, 'executor'>;
  };
}
export async function start_production_server(
  dependencies: ProductionServerDependencies,
  onShutdownComplete?: ShutdownCompletion,
): Promise<StartedServer> {
  const bindings = require_backend_bindings(dependencies.backends);
  if (
    typeof dependencies.environments?.factory !== 'function' ||
    !dependencies.environments.dependencies
  )
    throw new Error('Production environment and executor bindings are required');
  let backends: ReturnType<typeof compose_production_backends> | undefined;
  let transcript_sources: UsageTranscriptSource[] = [];
  let owner: ConversationCompositionContext['database'] | undefined;
  const composed = (context: ConversationCompositionContext) => {
    if (!backends) throw new Error('Production backend composition is absent');
    if (owner !== context.database)
      throw new Error('Production composition belongs to another server invocation');
    return backends;
  };
  return startServer({
    onShutdownComplete,
    async prepareConversationComposition(context, signal) {
      if (owner !== undefined && owner !== context.database)
        throw new Error('Production composition belongs to another server invocation');
      owner = context.database;
      backends = compose_production_backends(
        context,
        prepare_machine_backends(bindings.drivers),
        bindings,
      );
      transcript_sources = await driver_transcript_sources(bindings.drivers, process.env);
    },
    createExecutor(context) {
      return new HomeExecutorRegistry(context.database, context.clock, {
        db_path: context.config.db_path,
        changes: context.changes,
        media_signal: context.media_signal,
        application_revision: context.config.app_sha ?? 'unknown',
        original_enabled: context.config.executor_id !== null,
      });
    },
    readOpenRuns: (context) => context.executor?.open_runs() ?? new Map(),
    enableWorkerReadiness: true,
    areaLoops: { measureSources: true },
    notificationDelivery: production_notification_delivery,
    stallChecker(context) {
      if (!backends) throw new Error('Production backend composition is absent');
      return production_stall_checker(backends.stall_sources)(context);
    },
    createConversationCore: (context) =>
      create_production_conversation_core(context, composed(context)),
    createBackendServices: (context) => composed(context).http,
    createUsageService: (context) =>
      makeUsageService(context.config, {
        now: () => context.clock.now(),
        transcriptSources: transcript_sources,
      }),
    async createEnvironments(context) {
      const operations = await dependencies.environments.factory(context, {
        ...dependencies.environments.dependencies,
        executor: context.executor ?? null,
      });
      return createEnvironmentRuntime(context, operations);
    },
  });
}

/** The production core and its executor recovery callbacks share one invocation. */
export function create_production_conversation_core(
  context: ConversationCompositionContext,
  current: ReturnType<typeof compose_production_backends>,
): SqliteProcessConversationSystem {
  let system!: SqliteProcessConversationSystem;
  system = new SqliteProcessConversationSystem({
    wait_registry: WAITS,
    write_admission: context.write_admission,
    remote_recovery: executor_remote_recovery(context.database, () => system),
    store: context.record.store,
    backend_registry: current.registry,
    execution_refusal: current.execution_refusal,
    delivery_model_refusal: (backend, model, conversation_id) =>
      new BackendStateStore(context.database).delivery_model_refusal(
        backend,
        model,
        conversation_id,
      ),
    message_files: new ConversationMessageFiles(context.config.db_path),
    unix_time_now: () => context.clock.nowUnix(),
    require_runtime_ownership: context.require_runtime_ownership,
    require_signal_current: () => context.publication.current_read(),
    save_attempt: context.publication.save_attempt,
    on_shutdown: context.revoke_signal,
    on_held_model_change: (conversation_id, model, reasoning_effort) =>
      remember_ticket_choice(
        context.database,
        conversation_id,
        { model, reasoning_effort },
        context.clock.nowUnix(),
      ),
    publish_event: (event) => context.record.live_tail.publish_event(event),
    publish_frame: (id, frame) => context.record.live_tail.publish_frame(id, frame),
    publish_status_changed: (id) => context.record.live_tail.views.publish_status_changed(id),
    dangerous_mode: () => context.database.read(read_dangerous_mode).enabled,
    emit_change: () => context.changes.emit(),
  });
  return system;
}

/** Shared by the real core constructor and scriptable invocation hosts. */
export function executor_remote_recovery(
  database: Database,
  system: () => SqliteProcessConversationSystem,
): NonNullable<ConversationCoreOptions['remote_recovery']> {
  return {
    retire_replaced: (reference, replaced_by, undelivered_message) =>
      close_run_and_record_machine_process_interruption(
        database,
        reference,
        replaced_by,
        now_ms(),
        {
          undelivered_message,
        },
      ),
    close_rewritten: (conversation_id, turn_number, note) =>
      database.write((tx) =>
        close_machine_interruption_of_turn(tx, conversation_id, turn_number, note),
      ),
    recover: (conversation_id) =>
      recover_conversations(system(), database, {
        conversation_ids: [conversation_id],
        mode: PromptDeliveryMode.send_now,
      }),
  };
}
