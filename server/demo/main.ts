import { mkdtempSync, rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { loadConfig } from '../core/config.ts';
import { startServer } from '../core/start.ts';
import { makeUsageService } from '../conversation/usage/composition.ts';
import { run_application_process } from '../lifecycle/application.ts';
import { demoExposure } from './exposure.ts';
import { seedDemo } from './seed.ts';

const [runtimeDirectory, port, revision] = process.argv.slice(2);
if (
  !runtimeDirectory ||
  !isAbsolute(runtimeDirectory) ||
  !/^\d+$/.test(port ?? '') ||
  Number(port) < 1024 ||
  Number(port) > 65535 ||
  !/^[a-f0-9]{40}$/.test(revision ?? '')
)
  throw new Error('Expected an absolute demo runtime directory, a port, and a commit SHA');

const instance = mkdtempSync(join(runtimeDirectory, 'home-'));
const databasePath = join(instance, 'planning.db');
const config = loadConfig(join(instance, 'config.yaml'), {
  PLAN_DB_PATH: databasePath,
  PLAN_PORT: port,
  PLAN_APP_SHA: revision,
  PLAN_DISPATCH_ENABLED: '0',
  PLAN_NOTIFICATIONS_ENABLED: '0',
});

await run_application_process(
  {
    async start(onShutdownComplete) {
      seedDemo(databasePath);
      return startServer({
        config,
        httpExposure: demoExposure,
        createUsageService: ({ config, clock }) =>
          makeUsageService(config, { now: () => clock.now(), ratesFetcher: () => null }),
        onShutdownComplete,
      });
    },
  },
  (code) => {
    rmSync(instance, { recursive: true, force: true });
    process.exit(code);
  },
);
