import { work_move_runtime } from '../work_moves/operations.ts';
/** Production loop factories remain explicit until the production core composes them. */
import { VideoUploadService } from '../conversation/video_uploads/service.ts';
import { ConversationMessageFiles } from '../conversation/record/message_files.ts';
import { composeAreaLoops } from '../areas.ts';
import type { AreaLoopOptions } from '../areas.ts';
import type { OwnedAreaContext } from '../core/authority/register.ts';
import { prepare_background_loops } from '../core/loops.ts';
import type { CommandRunTransport } from '../runtime/command_step_start.ts';
import { configured_worker_type_registry } from '../worker_types/configuration.ts';
import { NotificationLoop } from '../notifications/runtime.ts';
import { StandardsWebPushAdapter } from '../notifications/web_push.ts';
import { TokenAPNsAdapter } from '../notifications/apns.ts';
import { reconcile_attention } from '../notifications/data.ts';
import { reconcile_live_activity_attempts } from '../notifications/live_activity_data.ts';
import {
  capture_conversation_attention,
  forget_kept_attention,
  keep_attention_checkpoint,
  kept_attention_matches_replay,
} from '../notifications/attention.ts';
import { StallChecker } from '../stalls/checker.ts';
import { WAITS } from '../stalls/registry.ts';
import type { StallSource } from '../stalls/contracts.ts';
import { observe_shutdown } from '../conversation/shutdown.ts';
import { ShutdownDeadlineExceeded } from './contracts.ts';
import type {
  BackgroundCompositionContext,
  BackgroundServiceFactory,
  ComposedBackgroundService,
  StopOptions,
} from './contracts.ts';

export function dispatcher_admitted(
  config: BackgroundCompositionContext['config'],
  owned: boolean,
) {
  return !config.test_mode && config.dispatch_enabled && owned;
}
export function reconcile_background_attention(
  context: Pick<BackgroundCompositionContext, 'database'>,
): void {
  context.database.write(reconcile_attention);
}
/**
 * The start trusts each conversation's kept attention. After the start, this compares each
 * one with a full replay of its history, one conversation per turn of the event loop, so the
 * server keeps answering. A difference is a bug in the kept state. The check corrects it and
 * writes it to the log.
 */
export function kept_attention_check(
  context: Pick<BackgroundCompositionContext, 'database' | 'clock'>,
): ComposedBackgroundService {
  let stop_requested = false;
  let run = Promise.resolve();
  const check = async () => {
    const ids = context.database.read((sql) =>
      sql
        .all<{ conversation_id: string }>(
          'SELECT conversation_id FROM conversations ORDER BY conversation_id',
        )
        .map((row) => row.conversation_id),
    );
    for (const conversation_id of ids) {
      await new Promise((resolve) => setImmediate(resolve));
      if (stop_requested) return;
      try {
        if (context.database.read((sql) => kept_attention_matches_replay(sql, conversation_id)))
          continue;
        context.database.write((tx) => {
          forget_kept_attention(tx, conversation_id);
          capture_conversation_attention(tx, conversation_id, context.clock.nowUnix());
          keep_attention_checkpoint(tx, conversation_id);
        });
        console.error(
          `Kept attention differed from its history and was corrected: conversation=${conversation_id}`,
        );
      } catch (error) {
        // One failed conversation does not end the check of the others.
        console.error(`Kept attention check failed: conversation=${conversation_id}`, error);
      }
    }
  };
  return {
    start() {
      run = check().catch((error: unknown) => {
        console.error('Kept attention check failed', error);
      });
    },
    close() {
      stop_requested = true;
      return run;
    },
    settled: () => run,
  };
}
export const production_notification_delivery: BackgroundServiceFactory = (context) => {
  const loop = new NotificationLoop({
    database: context.database,
    clock: context.clock,
    canonical_origin: context.config.trusted_ingress_canonical_origin,
    adapter: new StandardsWebPushAdapter(),
    apns_adapter: context.config.apns ? new TokenAPNsAdapter(context.config.apns) : null,
    write_admission: context.conversationSystem?.write_admission,
  });
  let unsubscribe: (() => void) | undefined;
  return {
    start() {
      context.database.write((sql) =>
        reconcile_live_activity_attempts(sql, context.clock.nowUnix()),
      );
      // Only a commit that changed attention, a Review skip or a phone's Live Activity can make a
      // push due. The timer retries the rest.
      unsubscribe = context.changes.attention.subscribe(() => loop.wake());
      loop.start(context.config.tick_seconds);
    },
    close(options) {
      let stopped!: Promise<void>;
      try {
        unsubscribe?.();
      } finally {
        unsubscribe = undefined;
        stopped = loop.stop(options);
        void stopped.catch(() => {});
      }
      return stopped;
    },
    settled: () => loop.settled(),
  };
};
export function production_stall_checker(
  sources: () => readonly StallSource[],
): BackgroundServiceFactory {
  return (context) => {
    const checker = new StallChecker(context.database, WAITS, sources, () =>
      context.clock.now().getTime(),
    );
    let actual = Promise.resolve();
    return {
      start: () => checker.start(),
      close(stop) {
        actual = checker.close();
        return observe_shutdown(
          actual,
          stop,
          new ShutdownDeadlineExceeded(['stall checker']).message,
          ['stall checker'],
        );
      },
      settled: () => actual,
    };
  };
}
export function compose_background_services(
  context: OwnedAreaContext,
  options: {
    dispatcher_owned: boolean;
    enable_worker_readiness?: boolean;
    before_poll?: () => boolean;
    /** Carries command stages to their machines: the executor registry. */
    command_runs?: CommandRunTransport | null;
    areaLoops?: AreaLoopOptions;
    notificationDelivery?: BackgroundServiceFactory;
    stallChecker?: BackgroundServiceFactory;
  },
): ComposedBackgroundService {
  const services: ComposedBackgroundService[] = [];
  let stopped: Promise<void> | undefined;
  let started = false;
  let starting: Promise<void> | undefined;
  let actual_stop: Promise<void> | undefined;
  let stopping_options: StopOptions | undefined;
  const own = (factory: () => ComposedBackgroundService) => {
    let service: ComposedBackgroundService | undefined;
    let closed_service: ComposedBackgroundService | undefined;
    let late_cleanup: Promise<void> | undefined;
    services.push({
      async start() {
        service = factory();
        if (stopped) {
          // A factory can synchronously request stop before returning its owner.
          // The earlier close saw no service. Join this late cleanup explicitly.
          if (service !== closed_service) {
            closed_service = service;
            const { promise, resolve, reject } = Promise.withResolvers<void>();
            late_cleanup = promise;
            void late_cleanup.catch(() => {});
            const actuals: Promise<unknown>[] = [];
            try {
              actuals.push(
                Promise.resolve(service.close(stopping_options!)).catch((error: unknown) => {
                  if (!(error instanceof ShutdownDeadlineExceeded)) throw error;
                }),
              );
            } catch (error) {
              actuals.push(Promise.reject(error));
            }
            try {
              actuals.push(service.settled());
            } catch (error) {
              actuals.push(Promise.reject(error));
            }
            void Promise.allSettled(actuals).then((results) => {
              const failures = results.filter((result) => result.status === 'rejected');
              if (failures.length)
                reject(
                  new AggregateError(
                    failures.map((failure) => failure.reason),
                    'Late background cleanup failed',
                  ),
                );
              else resolve();
            });
          }
          await late_cleanup;
          return;
        }
        await service.start();
      },
      close: (stop) => {
        closed_service = service;
        return service?.close(stop);
      },
      settled: () => late_cleanup ?? service?.settled() ?? Promise.resolve(),
    });
  };
  own(() => {
    const runtime = work_move_runtime(context.database);
    return { start() {}, close: (stop) => runtime.close(stop), settled: () => runtime.settled() };
  });
  const dispatch = dispatcher_admitted(context.config, options.dispatcher_owned);
  const notifications =
    !context.config.test_mode &&
    options.dispatcher_owned &&
    (context.config.notifications_enabled ?? context.config.dispatch_enabled);
  const factoryContext: BackgroundCompositionContext = context;
  if (dispatch || notifications) {
    context.assert_database_owned();
    // Construction is side-effect free. Register each owner before starting it.
  }
  if (notifications) {
    if (options.notificationDelivery) own(() => options.notificationDelivery!(factoryContext));
  }
  // The production constructor supplies the real checker by default. Explicit test
  // factories remain allowed; dispatch and the polling lock do not gate diagnostics.
  if (options.stallChecker) own(() => options.stallChecker!(factoryContext));
  if (dispatch) {
    // The start reconciled attention from the kept state only when dispatch is admitted.
    own(() => kept_attention_check(context));
    own(() => {
      const conversation_system = context.conversationSystem;
      const worker = prepare_background_loops({
        enable_worker_readiness: options.enable_worker_readiness ?? false,
        mover: conversation_system
          ? {
              database: context.database,
              clock: context.clock,
              conversation_system,
              assert_database_owned: context.assert_database_owned,
              workspace_context: {
                db_path: context.config.db_path,
                workspace_root: context.config.workspace_root,
                automatic_tickets_created_after: context.config.automatic_tickets_created_after,
              },
              before_poll: options.before_poll,
            }
          : null,
        steps: conversation_system
          ? {
              connect_database: () => {
                context.assert_database_owned();
                return context.database;
              },
              conversation_system,
              worker_type_registry: configured_worker_type_registry(),
              now: () => context.clock.nowUnix(),
              message_files: new ConversationMessageFiles(context.config.db_path),
              upload_service: new VideoUploadService(context.database, context.config.db_path),
              command_runs: options.command_runs ?? null,
            }
          : null,
      });
      return {
        start: () => worker.start(context.config.tick_seconds, context.changes),
        close: (stop) => worker.stop(stop),
        settled: () => worker.settled(),
      };
    });
    own(() => {
      const areas = composeAreaLoops(context, options.areaLoops);
      return {
        start: () => areas.start(),
        close: (stop) => areas.stop(stop),
        settled: () => areas.settled(),
      };
    });
  }
  return {
    start() {
      if (started || stopped) throw new Error('background services already started or stopped');
      started = true;
      starting = Promise.resolve().then(async () => {
        for (const service of services) {
          if (stopped) break;
          await service.start();
        }
      });
      return starting;
    },
    close(stop: StopOptions) {
      if (stopped) return stopped;
      stopping_options = stop;
      const drains: Promise<unknown>[] = [];
      actual_stop = Promise.resolve().then(async () => {
        for (const service of services) {
          try {
            drains.push(service.settled());
          } catch (error) {
            drains.push(Promise.reject(error));
          }
        }
        if (starting) drains.push(starting.catch(() => {}));
        const results = await Promise.allSettled(drains);
        const failures = results.filter((result) => result.status === 'rejected');
        if (failures.length)
          throw new AggregateError(
            failures.map((result) => result.reason),
            'Background shutdown failed',
          );
      });
      // Publish the fixed observer before any close callback can reenter composition.
      stopped = observe_shutdown(
        actual_stop,
        stop,
        new ShutdownDeadlineExceeded(['background services']).message,
        ['background services'],
      );
      // Every close fences its producer synchronously, before any drain is awaited.
      for (const service of services) {
        try {
          drains.push(
            Promise.resolve(service.close(stop)).catch((error: unknown) => {
              if (!(error instanceof ShutdownDeadlineExceeded)) throw error;
            }),
          );
        } catch (error) {
          drains.push(Promise.reject(error));
        }
      }
      return stopped;
    },
    settled: () =>
      actual_stop ?? Promise.all(services.map((service) => service.settled())).then(() => {}),
  };
}
