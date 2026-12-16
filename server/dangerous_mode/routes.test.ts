import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import Fastify from 'fastify';
import { afterEach, expect, test, vi } from 'vitest';
import { buildClock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import { createDatabase } from '../core/database/index.ts';
import { registerArea } from '../core/authority/register.ts';
import { installCompatibility } from '../core/http/compatibility.ts';
import { installMiddleware } from '../core/http/middleware.ts';
import type { ConversationSystem } from '../conversation/contracts.ts';
import { launch_headers } from '../testing/launch_identity.ts';
import { routes } from './routes.ts';

// Distinct risk: only the owner may change Dangerous mode, which is stricter than the rule for
// Panels itself, where the Chief stands as high as the owner. Inject crosses the real identity,
// middleware and admission hooks with each caller's real credential, without a server host.
const OWNER_LOGIN = { 'tailscale-user-login': 'owner@example.test' };
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});
async function host() {
  const dir = mkdtempSync(join(tmpdir(), 'panels-dangerous-mode-')),
    path = join(dir, 'db.sqlite');
  const setup = new BetterSqlite3(path);
  setup.exec(
    `CREATE TABLE recipient_lifecycles(recipient_kind TEXT,recipient_id TEXT,generation INTEGER,retiring INTEGER); CREATE TABLE managers(id TEXT PRIMARY KEY); CREATE TABLE tickets(id TEXT PRIMARY KEY,manager_kind TEXT,manager_id TEXT,conversation_id TEXT); CREATE TABLE ticket_conversations(conversation_id TEXT PRIMARY KEY,ticket_id TEXT); CREATE TABLE agents(agent_key TEXT PRIMARY KEY,conversation_id TEXT); CREATE TABLE agent_launch_tokens(token_hash TEXT PRIMARY KEY,conversation_id TEXT UNIQUE); INSERT INTO managers VALUES ('m'); INSERT INTO tickets VALUES ('t','manager','m','c_worker'); INSERT INTO agents VALUES ('chief_of_staff','c_chief'),('manager_m','c_manager');
     CREATE TABLE dangerous_mode (id INTEGER PRIMARY KEY CHECK (id=1), enabled INTEGER NOT NULL CHECK (enabled IN (0,1)), changed_at INTEGER NOT NULL);`,
  );
  setup.close();
  const database = createDatabase(path),
    app = Fastify();
  installCompatibility(app);
  const config = loadConfig(undefined, {
    PLAN_DB_PATH: path,
    PLAN_TEST_MODE: '1',
    PLAN_FAKE_NOW: '2026-12-16T10:00:00+00:00',
  });
  config.trusted_ingress_provider = 'tailscale';
  config.trusted_ingress_allowed_login = 'owner@example.test';
  config.trusted_ingress_canonical_origin = 'https://panels.example';
  installMiddleware(app, config);
  const settle = vi.fn(async () => {});
  const conversationSystem = {
    settle_permission_asks_for_dangerous_mode: settle,
  } as unknown as ConversationSystem;
  registerArea(
    app,
    { prefix: '/api', routes },
    { database, config, clock: buildClock(config), conversationSystem },
  );
  cleanups.push(async () => {
    await app.close();
    database.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const turn = (headers: Record<string, string>, enabled: boolean) =>
    app.inject({ method: 'PUT', url: '/api/dangerous-mode', headers, payload: { enabled } });
  const enabled = async () =>
    (await app.inject({ url: '/api/dangerous-mode', headers: OWNER_LOGIN })).json().enabled;
  return { database, turn, enabled, settle };
}

test('the owner turns Dangerous mode on and off, and each change settles the waiting asks', async () => {
  const { turn, enabled, settle } = await host();
  expect(await enabled()).toBe(false);
  expect((await turn(OWNER_LOGIN, true)).statusCode).toBe(200);
  expect(await enabled()).toBe(true);
  expect(settle).toHaveBeenCalledTimes(1);
  // A failed settle is logged. The switch is already saved, so the owner still gets it back.
  settle.mockRejectedValueOnce(new Error('a release failed'));
  const off = await turn(OWNER_LOGIN, false);
  expect(off.statusCode).toBe(200);
  expect(off.json().enabled).toBe(false);
  expect(await enabled()).toBe(false);
  // Off also settles: it gives back the asks that Dangerous mode claimed and did not answer.
  expect(settle).toHaveBeenCalledTimes(2);
});

const callers: [
  string,
  (database: Parameters<typeof launch_headers>[0]) => Record<string, string>,
][] = [
  ['the Chief', (database) => launch_headers(database, 'c_chief')],
  ['a Manager', (database) => launch_headers(database, 'c_manager')],
  ['a Worker', (database) => launch_headers(database, 'c_worker')],
  // The CLI on his own device, with his login and no agent credential, is not the owner.
  [
    'the CLI',
    () => ({
      ...OWNER_LOGIN,
      'x-panels-client': JSON.stringify({ kind: 'cli', device_id: 'mac', version: 'development' }),
    }),
  ],
];
// One case walks every agent credential and the CLI through both directions.
test('the Chief, a Manager, a Worker and the CLI cannot turn Dangerous mode on or off', async () => {
  const { database, turn, enabled, settle } = await host();
  const refuse_all = async (wanted: boolean) => {
    for (const [name, headers] of callers) {
      const refused = await turn(headers(database), wanted);
      expect(refused.statusCode, name).toBe(400);
      expect(refused.json().error.code, name).toBe('agent_forbidden');
      expect(await enabled(), name).toBe(!wanted);
    }
  };
  await refuse_all(true);
  expect((await turn(OWNER_LOGIN, true)).statusCode).toBe(200);
  await refuse_all(false);
  // Only the owner's own change settled the waiting asks.
  expect(settle).toHaveBeenCalledTimes(1);
});
