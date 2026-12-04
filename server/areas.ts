import { observe_move_delivery } from './work_moves/delivery_events.ts';
import { Runtime as SourceRuntime } from './measure_sources/runtime/supervisor.ts';
import { observe_shutdown } from './conversation/shutdown.ts';
import { ShutdownDeadlineExceeded } from './lifecycle/contracts.ts';
import type { StopOptions } from './lifecycle/contracts.ts';
import { SourceScheduleLoop } from './measure_sources/schedule_loop.ts';
import { build_participants as source_participants } from './measure_sources/scheduling.ts';
import { createPreviewRoutes } from './previews/routes.ts';
import { routes as files } from './files/routes.ts';
import { routes as measures } from './measures/routes.ts';
import {
  routes as measureSources,
  admission as source_admission,
} from './measure_sources/routes.ts';
import { routes as datasets } from './datasets/routes.ts';
import { admission as measure_admission } from './measures/routes.ts';
import { configure_measure_resources } from './measures/resource_versions.ts';
import { routes as headlines } from './pages/routes.ts';
import { routes as attention } from './attention/routes.ts';
import { routes as conversationHistory } from './conversation/history/routes.ts';
import { configure_headline_resources } from './pages/resource_versions.ts';
import { configure_page_documents } from './pages/manager_documents.ts';
import { routes as credentials } from './credentials/routes.ts';
import {
  observe_events as observe_credential_requests,
  reconcile_deliveries as reconcile_credential_requests,
} from './credentials/requests/data.ts';
import { ManagerWakeLoop } from './manager_wakes/runtime.ts';
import {
  all_sender_messages_are_manager_notices,
  admit_notice_batch,
  mark_notices_leaving_queue,
  create_ticket_failure_notice,
} from './manager_wakes/data.ts';
import { PromptDispatchDecision } from './conversation/contracts.ts';
import type { OwnedAreaContext } from './core/authority/register.ts';
import { routes as managers } from './managers/routes.ts';
import { routes as machines } from './machines/routes.ts';
import { routes as workMoves } from './work_moves/routes.ts';
import { routes as messageDelivery } from './message_delivery/routes.ts';
import { configure_manager_resources } from './managers/resource_versions.ts';
import { routes as notifications } from './notifications/routes.ts';
import { initialize_notifications } from './notifications/data.ts';
import { close_home_worker_setups } from './ticket_workspaces/worker_setup.ts';
import {
  conversation_attention_snapshot,
  advance_conversation_attention,
  capture_conversation_attention,
} from './notifications/attention.ts';
import type { Clock } from './core/clock.ts';
import type { ConversationViewRuntime } from './conversation/views/routes.ts';
import { conversation_routes } from './tickets/conversation_routes.ts';
import { routes as membership } from './membership/routes.ts';
import { configure_conversation_start } from './runtime/conversation_start.ts';
import { configure_chief_resources } from './worker_settings/resource_versions.ts';
import {
  audit_ticket_registry_integrity,
  automated_maintenance_suppression_reason,
} from './tickets/data/index.ts';
import { is_memory_notice_sender_message_id } from './runtime/worker_memory.ts';
import { routes as tickets } from './tickets/routes.ts';
import { finalize as artifactLinks } from './files/catalog/links.ts';
import type { Config } from './core/config.ts';
import { initialize_worker_settings } from './worker_settings/startup.ts';
import { routes as workerSettings } from './worker_settings/routes.ts';
import type { Area } from './core/authority/register.ts';
import type { Database, CommitStep } from './core/database/index.ts';
import { routes as projects } from './projects/routes.ts';
import { routes as reviewSkips } from './review_skips/routes.ts';
import { createRoutes as createResourceRoutes } from './resource_versions/routes.ts';
import { providers as resourceProviders } from './resource_versions/registry.ts';
import type { ResourceProvider } from './resource_versions/contracts.ts';
import { createSignalNavigationRuntime } from './navigation/index.ts';
import { createConversationRuntime } from './conversation/record/runtime.ts';
import type { OpenRunTurn, ConversationStoreOptions } from './conversation/record/contracts.ts';
import type { LocalChildCustodyInspection } from './conversation/local_child_custody_contracts.ts';
import { deployment_participants } from './conversation/deploy_interruptions/participants.ts';
import type { SignalPublicationCoordinator } from './conversation/publication/coordinator.ts';

/** Each server owns one reconciled record and its publication attachment. */
export function createAreasRuntime(
  additionalResourceProviders: () => readonly ResourceProvider[] = () => [],
) {
  function recordOptions(
    config: Config,
    clock: Clock,
    local_child_custody?: LocalChildCustodyInspection,
  ): ConversationStoreOptions {
    return {
      ...deployment_participants(config.db_path),
      ...(local_child_custody === undefined ? {} : { local_child_custody }),
      event_participant(tx, conversation_id, payloads) {
        observe_move_delivery(tx, conversation_id, payloads, clock.now().getTime());
        return observe_credential_requests(tx, conversation_id, payloads);
      },
      startup_participant: reconcile_credential_requests,
      integer_now: () => clock.nowUnix(),
      all_are_notices: all_sender_messages_are_manager_notices,
      mark_notices_leaving_queue,
      automated_maintenance_suppression_reason,
      is_memory_notice: is_memory_notice_sender_message_id,
      failure_notice: create_ticket_failure_notice,
      admit_notice(tx, conversation_id, sender_message_id, now) {
        const [is_manager_notice, suppression_reason] = admit_notice_batch(tx, {
          conversation_id,
          sender_message_id,
          now,
        });
        return new PromptDispatchDecision({
          sender_message_id,
          is_manager_notice,
          suppression_reason,
        });
      },
      prepare_attention(tx, conversation_id) {
        const snapshot = conversation_attention_snapshot(tx, conversation_id);
        if (snapshot === null) return null;
        return (source, change) => {
          const attention = advance_conversation_attention(source, snapshot, change.written, {
            owner_read_through_sequence: change.owner_read_through_sequence,
            occurred_at: change.occurred_at,
          });
          capture_conversation_attention(source, conversation_id, change.occurred_at, attention);
        };
      },
    };
  }
  const conversation = createConversationRuntime();
  const previews = createPreviewRoutes();
  let publication: SignalPublicationCoordinator | undefined;
  let navigation: ReturnType<typeof createSignalNavigationRuntime> | undefined;
  let recordReady = false;
  let attached = false;
  const commitSteps: readonly CommitStep[] = [
    (tx) => publication?.finalize_signal(tx),
    artifactLinks,
    (tx) => {
      if (attached) navigation!.navigationCommitStep(tx);
    },
  ];
  return {
    previews,
    commitSteps,
    getRuntime: conversation.getRuntime,
    prepareActiveViews: conversation.prepare_active_views,
    startRecordReplay(admission?: { readonly sealed: boolean }): void {
      conversation.start_rebuild(admission);
    },
    async startNavigationServices(): Promise<void> {
      await navigation!.start();
    },
    async startPreviewServices(): Promise<void> {
      await previews.start();
    },
    async startRouteServices(): Promise<void> {
      await navigation!.start();
      await previews.start();
    },
    sealPreviews(): void {
      previews.seal();
    },
    stopPreviews(options: StopOptions, http_actual: Promise<void>): Promise<void> {
      return previews.stop(options, http_actual);
    },
    previewsSettled(): Promise<void> {
      return previews.settled();
    },
    bindRuntimeFacts(facts: ConversationViewRuntime['runtime_facts']): void {
      conversation.bind_runtime_facts(facts);
    },
    prepare(database: Database) {
      return database.write((tx) => audit_ticket_registry_integrity(tx, { startup: true }));
    },
    prepareRecord(
      database: Database,
      config: Config,
      clock: Clock,
      inspection: LocalChildCustodyInspection,
      open_runs: ReadonlyMap<string, OpenRunTurn>,
    ): Promise<void> {
      return conversation.prepare(database, recordOptions(config, clock, inspection), open_runs);
    },
    initialize(
      database: Database,
      config: Config,
      clock: Clock,
      beforeRuntime: () => void = () => {},
      open_runs: ReadonlyMap<string, OpenRunTurn> = new Map(),
    ): void {
      database.write((tx) => initialize_notifications(tx, clock.nowUnix()));
      // A Home setup ran inside the previous server process, which is gone.
      database.write(close_home_worker_setups);
      initialize_worker_settings(database, config);
      configure_conversation_start(database, config);
      configure_chief_resources(config);
      configure_manager_resources(clock);
      configure_measure_resources(clock);
      configure_headline_resources(clock);
      configure_page_documents();
      beforeRuntime();
      // The record owns the sole store, tail, reconciliation, and epoch rotation.
      conversation.initialize(database, config, recordOptions(config, clock), open_runs);
      recordReady = true;
    },
    bindPublication(source: SignalPublicationCoordinator): void {
      publication = source;
      navigation = createSignalNavigationRuntime(source);
    },
    attachNavigation(): void {
      navigation!.attach();
      attached = true;
    },
    get areas(): readonly Area[] {
      return [
        { prefix: '', routes: previews.routes },
        { prefix: '/api', routes: measures, admission: measure_admission },
        { prefix: '/api', routes: measureSources, admission: source_admission },
        { prefix: '/api', routes: datasets, admission: measure_admission },
        { prefix: '/api', routes: headlines },
        { prefix: '/api', routes: attention },
        { prefix: '/api', routes: conversationHistory },
        { prefix: '', routes: files },
        { prefix: '/api', routes: credentials },
        { prefix: '/api', routes: managers },
        { prefix: '/api', routes: machines },
        { prefix: '/api', routes: workMoves },
        { prefix: '/api', routes: messageDelivery },
        { prefix: '/api', routes: notifications },
        { prefix: '/api', routes: tickets },
        { prefix: '/api', routes: conversation_routes },
        { prefix: '/api', routes: membership },
        { prefix: '/api', routes: projects },
        { prefix: '/api', routes: reviewSkips },
        { prefix: '/api', routes: workerSettings },
        {
          prefix: '/api',
          routes: createResourceRoutes([...resourceProviders, ...additionalResourceProviders()]),
        },
        { prefix: '/api/navigation/view', routes: navigation!.routes },
        { prefix: '/api/conversation', routes: conversation.routes },
      ];
    },
    closeSubscriptions(): void {
      if (recordReady) conversation.getRuntime().live_tail.close_all_subscriptions();
    },
    sealRecord(): void {
      conversation.seal();
    },
    async closeRecord(): Promise<void> {
      await conversation.close();
      recordReady = false;
    },
    detachNavigation(): void {
      navigation?.close();
      attached = false;
    },
  };
}

/** The lifecycle composer opts into production loops at this composition point. */
export interface AreaLoopOptions {
  managerWakes?: boolean;
  measureSources?: boolean;
}
export function composeAreaLoops(context: OwnedAreaContext, options: AreaLoopOptions = {}) {
  let sources: SourceScheduleLoop | undefined;
  let wakes: ManagerWakeLoop | undefined;
  let unsubscribe: (() => void) | undefined;
  let closing: Promise<void> | undefined;
  let actual_stop: Promise<void> | undefined;
  if (options.managerWakes) {
    context.assert_database_owned();
    if (!context.conversationSystem) throw new Error('Manager wakes require a conversation system');
    wakes = new ManagerWakeLoop({
      database: context.database,
      clock: context.clock,
      conversation_system: context.conversationSystem,
      assert_database_owned: context.assert_database_owned,
      workspace_context: {
        db_path: context.config.db_path,
        workspace_root: context.config.workspace_root,
        automatic_tickets_created_after: context.config.automatic_tickets_created_after,
      },
    });
  }
  if (options.measureSources && context.config.automatic_tickets_created_after === undefined) {
    context.assert_database_owned();
    sources = new SourceScheduleLoop({
      database: context.database,
      clock: context.clock,
      participants: source_participants(context, new SourceRuntime()),
      assert_database_owned: context.assert_database_owned,
      write_admission: context.conversationSystem?.write_admission,
    });
  }
  return {
    start(): void {
      sources?.start(context.config.tick_seconds);
      if (!wakes) return;
      unsubscribe = context.changes.subscribe(() => wakes?.wake());
      wakes.start(context.config.tick_seconds);
    },
    stop(options: StopOptions): Promise<void> {
      if (closing) return closing;
      const stop = options;
      const drains: Promise<unknown>[] = [];
      actual_stop = Promise.resolve().then(async () => {
        for (const actual of [() => wakes?.settled(), () => sources?.settled()]) {
          try {
            drains.push(Promise.resolve(actual()));
          } catch (error) {
            drains.push(Promise.reject(error));
          }
        }
        const results = await Promise.allSettled(drains);
        const failures = results.filter((result) => result.status === 'rejected');
        if (failures.length)
          throw new AggregateError(
            failures.map((result) => result.reason),
            'Area loop shutdown failed',
          );
      });
      closing = observe_shutdown(
        actual_stop,
        stop,
        'Shutdown deadline expired; ownership retained: area loops',
        ['area loops'],
      );
      try {
        unsubscribe?.();
      } catch (error) {
        drains.push(Promise.reject(error));
      }
      unsubscribe = undefined;
      for (const close of [() => wakes?.stop(stop), () => sources?.stop(stop)]) {
        try {
          drains.push(
            Promise.resolve(close()).catch((error: unknown) => {
              if (!(error instanceof ShutdownDeadlineExceeded)) throw error;
            }),
          );
        } catch (error) {
          drains.push(Promise.reject(error));
        }
      }
      return closing;
    },
    settled: () =>
      actual_stop ?? Promise.all([wakes?.settled(), sources?.settled()]).then(() => {}),
  };
}
