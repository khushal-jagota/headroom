import { resource_epoch } from './epoch.ts';
import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import { requiredQuery, scalarQueries } from '../list_reads/http.ts';
import type { ResourceProvider } from './contracts.ts';
import { checkedKey, parseKeys, revisionFor } from './logic/index.ts';
import { capture, providers } from './registry.ts';
import { stringify_numeric_response } from '../core/http/numeric_intake.ts';
export function createRoutes(
  providers: readonly ResourceProvider[],
): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    app.setReplySerializer((payload, statusCode) =>
      stringify_numeric_response(payload, statusCode >= 200 && statusCode < 300),
    );
    const epoch = resource_epoch(app);
    app.get<{ Querystring: { keys?: string } }>('/resource-versions', async (request, reply) => {
      const query = scalarQueries(request.query);
      if (!requiredQuery(query.keys, 'keys', reply)) return;
      const keys = parseKeys(query.keys);
      const resources = services.database.read((sql) =>
        keys.map((key) => ({
          key,
          revision: revisionFor(key, (checked) =>
            services.allowsResourceKey?.(checked) === false
              ? null
              : capture(providers, sql, request, checked),
          ),
        })),
      );
      return { epoch, resources };
    });
    app.get<{ Querystring: { key?: string } }>('/resource-body', async (request, reply) => {
      const query = scalarQueries(request.query);
      if (!requiredQuery(query.key, 'key', reply)) return;
      const key = checkedKey(query.key);
      return services.database.read((sql) => {
        const snapshot =
          services.allowsResourceKey?.(key) === false
            ? null
            : capture(providers, sql, request, key);
        if (snapshot === null)
          throw new PlannerError('not_found', 'unregistered resource', { key });
        return { epoch, key, revision: snapshot.revision, body: snapshot.read() };
      });
    });
  };
}
export const routes = createRoutes(providers);
