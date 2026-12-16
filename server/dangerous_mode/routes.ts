/** Dangerous mode: every caller can read the switch, and only the owner can change it. */
import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import { read_dangerous_mode, write_dangerous_mode } from './data.ts';

export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  app.get('/dangerous-mode', () => services.database.read(read_dangerous_mode));
  app.put(
    '/dangerous-mode',
    {
      schema: {
        body: {
          type: 'object',
          required: ['enabled'],
          additionalProperties: false,
          properties: { enabled: { type: 'boolean' } },
        },
      },
    },
    async (request) => {
      // Stricter than the rule for Panels itself: the Chief stands above Panels but not here.
      const caller = services.identity(request).principal;
      if (caller.kind !== 'owner')
        throw new PlannerError('agent_forbidden', 'only the owner can change Dangerous mode', {
          principal_kind: caller.kind,
        });
      const { enabled } = request.body as { enabled: boolean };
      const saved = services.database.write((tx) =>
        write_dangerous_mode(tx, enabled, services.clock.nowUnix()),
      );
      // On, it answers the asks that wait. Off, it waits for answers already on their way, then
      // gives back every ask that Dangerous mode claimed and did not answer.
      // The switch is saved. A failure here is logged, so the caller still learns the new state.
      try {
        await services.conversationSystem?.settle_permission_asks_for_dangerous_mode?.();
      } catch (error) {
        console.error('dangerous mode settle failed', error);
      }
      return saved;
    },
  );
};
