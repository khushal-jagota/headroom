import { createHash, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import { HttpError } from '../core/http/errors.ts';
import { raw_header_map } from '../core/http/middleware.ts';
import { DatabaseCredentialResolver, FileCredentialCipher } from '../credentials/store.ts';
import { scalarQueries } from '../list_reads/http.ts';
import { WORK_ACTIVITY_CREDENTIAL } from './configuration.ts';
import type { WorkActivityJob } from './contracts.ts';
import { work_activity_window } from './work_activity.ts';

const digest = (token: string) => createHash('sha256').update(token).digest();

function allowed(request: FastifyRequest, services: AreaServices): boolean {
  const { kind } = services.identity(request).principal;
  // A local server also calls an anonymous request "owner" when ingress is disabled.
  if (kind === 'chief' || (kind === 'owner' && services.config.trusted_ingress_provider))
    return true;
  const headers = raw_header_map(request.raw).get('authorization');
  if (headers?.length !== 1) return false;
  const token = /^Bearer\s+(\S+)$/i.exec(headers[0]!)?.[1];
  if (!token) return false;
  // This credential authorizes only this read. It never becomes a Panels identity.
  try {
    return services.database.read((sql) => {
      const cipher = new FileCredentialCipher(services.config.credential_key_path, true);
      const { secret } = new DatabaseCredentialResolver(sql, cipher).resolve({
        scheme: 'local',
        name: WORK_ACTIVITY_CREDENTIAL,
      });
      return secret.kind === 'bearer' && timingSafeEqual(digest(secret.token), digest(token));
    });
  } catch (error) {
    if (error instanceof PlannerError && error.code === 'validation') return false;
    throw error;
  }
}

async function report(job: WorkActivityJob) {
  const worker = new Worker(new URL('./work_activity_worker.ts', import.meta.url), {
    workerData: job,
    execArgv: [],
  });
  const [result] = await once(worker, 'message');
  return result;
}

export const work_activity_routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  let ready = Promise.resolve();
  app.get('/work-activity', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!allowed(request, services)) throw new HttpError(403, 'Work activity access required');
    const q = scalarQueries(request.query as Record<string, string | undefined>);
    const window = work_activity_window(q.first_date, q.last_date, services.clock.nowUnix());
    // Like Attention, keep only one history snapshot open at a time.
    const result = ready.then(() => report({ ...window, path: services.config.db_path }));
    ready = result.then(
      () => {},
      () => {},
    );
    return result;
  });
};
