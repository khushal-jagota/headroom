import type { Area, OwnedAreaContext } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import { ConversationLinkLock } from '../runtime/conversation_start.ts';
import { configured_worker_type_registry } from '../worker_types/configuration.ts';
import { Mover } from './mover.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';

/** One mover pass on demand, for test hosts that run without the production loops. */
export function moverTestArea(context: OwnedAreaContext, getStopOptions: () => StopOptions): Area {
  let mover: Mover | undefined;
  const passes = new ConversationLinkLock();
  return {
    prefix: '/api/test/poll',
    routes: async (app) => {
      app.addHook('onClose', async () => {
        await mover?.stop(getStopOptions());
      });
      app.post('/mover', async () =>
        passes.run(async () => {
          context.assert_database_owned();
          const conversation_system = context.conversationSystem;
          if (!context.config.test_mode || !conversation_system)
            throw new PlannerError('validation', 'mover passes require a test conversation system');
          mover ??= new Mover({
            database: context.database,
            clock: context.clock,
            assert_database_owned: context.assert_database_owned,
            workspace_context: {
              db_path: context.config.db_path,
              workspace_root: context.config.workspace_root,
            },
            conversation_system,
            steps: {
              connect_database: () => context.database,
              conversation_system,
              worker_type_registry: configured_worker_type_registry(),
              now: () => context.clock.nowUnix(),
            },
          });
          const started = await mover.poll_once();
          await mover.drain();
          return { started: started.sort() };
        }),
      );
    },
  };
}
