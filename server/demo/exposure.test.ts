import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createApp } from '../app.ts';
import { loadConfig } from '../core/config.ts';
import { createDatabase } from '../core/database/index.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import { routes as machines } from '../machines/routes.ts';
import { demoExposure } from './exposure.ts';
import { seedDemo } from './seed.ts';

// Demo callers have owner authority. The ordinary authority tests cannot prove
// that the demo HTTP boundary blocks the real enrollment writers for that caller.
test('the demo exposes machine status but cannot issue a machine identity', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'panels-demo-'));
  const config = loadConfig(join(dir, 'config.yaml'), { PLAN_DB_PATH: join(dir, 'planning.db') });
  try {
    seedDemo(config.db_path);
    const database = createDatabase(config.db_path);
    try {
      const app = await createApp(config, {
        database,
        areas: [{ prefix: '/api', routes: machines }],
        httpExposure: demoExposure,
      });
      try {
        const status = await app.inject({ method: 'GET', url: '/api/machines' });
        expect(status.statusCode).toBe(200);
        expect(status.json().machines).toMatchObject([{ is_home: true, available: false }]);
        for (const url of [
          '/api/machines',
          '/api/machines/join-command',
          `/api/machines/${HOME_MACHINE_ID}/credential`,
        ]) {
          const refusal = await app.inject({ method: 'POST', url, payload: { name: 'New Mac' } });
          expect(refusal.statusCode).toBe(404);
        }
        expect(
          database.read((sql) => sql.all('SELECT * FROM machine_executor_credentials')),
        ).toEqual([]);
      } finally {
        await app.close();
      }
    } finally {
      database.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
