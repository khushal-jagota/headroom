import { ScreenSnapshots } from '../screens/snapshot.ts';
import { client_version_meta } from '../client_versions/meta.ts';
import { HOME_COMPATIBILITY_LEVEL } from '../ios_compatibility/policy.ts';
import type { FastifyInstance } from 'fastify';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from './config.ts';
import type { Clock } from './clock.ts';
import { TestClock } from './clock.ts';
import { PlannerError } from './contracts.ts';
import { registerArea } from './authority/register.ts';
import type { Database } from './database/index.ts';
import { service_worker_script } from '../notifications/service_worker.ts';
import { indexHtml, mountStatic } from './http/static.ts';
import type { HomeUpdateTrial } from '../environments/updates/home_trial.ts';

export async function registerCoreRoutes(
  app: FastifyInstance,
  config: Config,
  clock: Clock,
  root: string,
  database: Database,
  waiting_screens_root?: () => string | null,
  trial?: HomeUpdateTrial | null,
): Promise<void> {
  const version_meta = client_version_meta(root, config.app_sha);
  const screens = new ScreenSnapshots(root, waiting_screens_root);
  app.get('/api/meta', async (_request, reply) => {
    reply.header('cache-control', 'no-store');
    return {
      test_mode: config.test_mode,
      app_sha: config.app_sha,
      ios_home_compatibility_level: HOME_COMPATIBILITY_LEVEL,
      ...version_meta,
      ...(await screens.meta()),
    };
  });
  app.get<{ Params: { sha256: string } }>('/api/screens/:sha256', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const payload = await screens.payload(request.params.sha256);
    if (payload === null) return reply.code(404).send({ detail: 'Unknown screen snapshot.' });
    return payload;
  });
  app.get('/api/health', async (request, reply) => {
    if (config.app_sha === null) {
      if (config.test_mode) return { ready: true, app_sha: null };
      return reply.code(503).send({ ready: false, error: 'missing app SHA' });
    }
    const rawExpected = (
      request.query as {
        expected_sha?: string | string[];
      }
    ).expected_sha;
    const expected = Array.isArray(rawExpected) ? rawExpected.at(-1) : rawExpected;
    if (expected !== config.app_sha)
      return reply.code(503).send({ ready: false, error: 'expected app SHA required' });
    if (trial?.active) {
      const prepared_attempt_id = trial.prepared_attempt_id;
      if (!prepared_attempt_id)
        return reply
          .code(503)
          .send({ ready: false, error: 'Waiting for the enrolled home machine' });
      return { ready: true, app_sha: config.app_sha, prepared_attempt_id };
    }
    return { ready: true, app_sha: config.app_sha };
  });
  app.get('/', async (_request, reply) =>
    reply
      .header('content-type', 'text/html; charset=utf-8')
      .header('cache-control', 'no-cache, must-revalidate')
      .send(await indexHtml(root, config.app_sha)),
  );
  app.get('/service-worker.js', async (_request, reply) =>
    reply
      .header('content-type', 'application/javascript')
      .header('cache-control', 'no-cache')
      .send(await service_worker_script()),
  );
  if (existsSync(join(root, 'web/dist')))
    await mountStatic(app, '/_app', join(root, 'web/dist'), true);
  await mountStatic(app, '/assets', join(root, 'assets'));
  await mountStatic(app, '/static', join(root, 'static'));
  if (config.test_mode) {
    registerArea(
      app,
      {
        prefix: '/api',
        routes: async (scope) => {
          scope.post('/test/set-now', async (request, reply) => {
            const body = request.body;
            if (body == null)
              return reply.code(422).send({
                detail: [{ type: 'missing', loc: ['body'], msg: 'Field required', input: null }],
              });
            if (typeof body !== 'object' || Array.isArray(body))
              return reply.code(422).send({
                detail: [
                  {
                    type: 'dict_type',
                    loc: ['body'],
                    msg: 'Input should be a valid dictionary',
                    input: body,
                  },
                ],
              });
            const raw = (
              body as {
                now?: unknown;
              }
            ).now;
            if (typeof raw !== 'string' || !raw.trim())
              throw new PlannerError('validation', "body must carry an ISO 'now' string");
            try {
              new TestClock(raw);
            } catch {
              throw new PlannerError('validation', `invalid ISO datetime: ${JSON.stringify(raw)}`);
            }
            if (!(clock instanceof TestClock))
              throw new PlannerError(
                'validation',
                'clock is not a TestClock; start with PLAN_FAKE_NOW set',
              );
            clock.set(raw);
            return { now: clock.isoformat() };
          });
        },
      },
      { database, config, clock },
    );
  }
}
