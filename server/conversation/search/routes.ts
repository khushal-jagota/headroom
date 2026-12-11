import { fileURLToPath } from 'node:url';
import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../../core/authority/register.ts';
import { PlannerError } from '../../core/contracts.ts';
import { observe_promise } from '../../core/promise_observer.ts';
import type { OwnedOneShotChildren } from '../../lifecycle/contracts.ts';
import { child_lifetime, signal_child } from '../../lifecycle/owned_processes.ts';
import { scalarQueries } from '../../list_reads/http.ts';
import { search_query } from './contracts.ts';
import type { SearchRequest, SearchResponse } from './reader.ts';

const SEARCH_DEADLINE_MS = 8_000;
const READER = fileURLToPath(new URL('./reader.ts', import.meta.url));

export function createConversationSearchRoutes(
  children: OwnedOneShotChildren,
  deadline_ms = SEARCH_DEADLINE_MS,
): FastifyPluginAsync<AreaServices> {
  let active = false;
  return async (app, services) => {
    app.get<{ Querystring: Record<string, string | undefined> }>(
      '/search',
      async (request, reply) => {
        const { principal } = services.identity(request);
        if (
          principal.kind !== 'chief' &&
          principal.kind !== 'manager' &&
          principal.kind !== 'ticket'
        )
          throw new PlannerError(
            'agent_forbidden',
            'conversation search is available to Workers, Managers, and the Chief',
          );
        const query = search_query(scalarQueries(request.query));
        if (active)
          return reply.code(429).send({
            error: {
              code: 'retry_later',
              message: 'A conversation search is already running. Try again shortly.',
            },
          });

        const deadline = AbortSignal.any([children.signal, AbortSignal.timeout(deadline_ms)]);
        const child = children.spawn(process.execPath, [READER], {
          detached: false,
          stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        });
        active = true;
        let response: SearchResponse | undefined;
        child.once('message', (message: SearchResponse) => {
          response = message;
        });
        const closed = child_lifetime(child).closed.then(() => {
          active = false;
        });
        const input: SearchRequest = {
          database_path: services.config.db_path,
          caller: { kind: principal.kind, id: principal.id },
          query,
        };
        child.send(input, (error) => {
          if (error) signal_child(child, 'SIGKILL', false);
        });
        if (!(await observe_promise(closed, deadline)).completed) {
          signal_child(child, 'SIGKILL', false);
          return reply.code(503).send({
            error: {
              code: 'retry_later',
              message: children.signal.aborted
                ? 'Conversation search stopped during server shutdown.'
                : 'Conversation search reached its time limit. Try a narrower date range with --since or --before.',
            },
          });
        }
        if (response && 'error' in response && response.error === 'stale_cursor')
          throw new PlannerError(
            'validation',
            'The search cursor no longer matches. Start a new search.',
          );
        if (!response || 'error' in response) {
          console.error('Conversation search reader failed:', response?.error ?? child.exitCode);
          return reply.code(503).send({
            error: {
              code: 'retry_later',
              message: 'Conversation search is temporarily unavailable.',
            },
          });
        }
        return response.results;
      },
    );
  };
}
