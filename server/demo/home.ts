import { join } from 'node:path';
import { loadConfig } from '../core/config.ts';
import { startServer } from '../core/start.ts';
import { makeUsageService } from '../conversation/usage/composition.ts';
import type { ShutdownCompletion } from '../lifecycle/contracts.ts';
import { createDemoExposure } from './exposure.ts';
import { seedDemo } from './seed.ts';

export function demoConfig(instance: string, port: number, revision: string) {
  return loadConfig(join(instance, 'config.yaml'), {
    PLAN_DB_PATH: join(instance, 'planning.db'),
    PLAN_PORT: String(port),
    PLAN_APP_SHA: revision,
    PLAN_DISPATCH_ENABLED: '0',
    PLAN_NOTIFICATIONS_ENABLED: '0',
  });
}

export function startDemoHome(
  config: ReturnType<typeof demoConfig>,
  onShutdownComplete?: ShutdownCompletion,
  now?: () => number,
  listenerFd?: number,
) {
  seedDemo(config.db_path);
  return startServer({
    config,
    httpExposure: createDemoExposure(now),
    listenerFd,
    createUsageService: ({ config, clock }) =>
      makeUsageService(config, { now: () => clock.now(), ratesFetcher: () => null }),
    onShutdownComplete,
  });
}
