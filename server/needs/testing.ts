import type { Area, OwnedAreaContext } from '../core/authority/register.ts';
import { ConversationLinkLock } from '../runtime/conversation_start.ts';
import { Mover } from './mover.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';

/** One mover pass on demand, for hosts that run without the production loops. */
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
          if (!context.conversationSystem)
            throw new Error('the mover requires a conversation system');
          mover ??= new Mover({
            database: context.database,
            clock: context.clock,
            assert_database_owned: context.assert_database_owned,
            workspace_context: {
              db_path: context.config.db_path,
              workspace_root: context.config.workspace_root,
            },
            conversation_system: context.conversationSystem,
          });
          return { submission_ids: (await mover.poll_once()).sort() };
        }),
      );
    },
  };
}
