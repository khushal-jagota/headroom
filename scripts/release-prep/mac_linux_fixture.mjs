// Expose a migrated synthetic Linux home to a Mac executor over a private HTTPS tunnel.
// Run from the candidate checkout. The fixture directory holds its TLS files and origin.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer } from 'node:https';
import { once } from 'node:events';
import { isAbsolute, join } from 'node:path';
import { createDatabase } from '../../server/core/database/index.ts';
import { assert_test_database_path } from '../../server/core/test_paths.ts';
import { start_native_server } from '../../server/executor/machine/testing/native_server.ts';
import { issue_original_credential } from '../../server/machines/executor_credentials.ts';

const [root, portArgument, managedRoot] = process.argv.slice(2);
const dbPath = process.env.PLAN_DB_PATH;
assert.equal(process.env.PLAN_TEST_MODE, '1');
assert.equal(process.env.PLAN_DISPATCH_ENABLED, 'false');
assert.ok(isAbsolute(root) && isAbsolute(managedRoot));
assert.equal(dbPath, join(root, 'data', 'planner.db'));
assert_test_database_path(dbPath);

const candidate = process.env.PLAN_APP_SHA;
const origin = (await readFile(join(root, 'origin'), 'utf8')).trim();
const ingressLogin = 'rehearsal@example.invalid';
assert.match(candidate, /^[a-f0-9]{40}$/);
assert.match(origin, /^https:\/\/127\.0\.0\.1:[0-9]+$/);
Object.assign(process.env, {
  PLAN_TRUSTED_INGRESS_PROVIDER: 'tailscale',
  PLAN_TRUSTED_INGRESS_ALLOWED_LOGIN: ingressLogin,
  PLAN_TRUSTED_INGRESS_CANONICAL_ORIGIN: origin,
});

const database = createDatabase(dbPath);
const credential = issue_original_credential(database, randomUUID()).credential;
database.close();

const fixture = await start_native_server(credential, { platform: 'darwin' });
const puts = [];
const proxy = createServer({
  key: await readFile(join(root, 'tls-key.pem')),
  cert: await readFile(join(root, 'inputs', 'ca.pem')),
}, (incoming, outgoing) => {
  const path = incoming.url?.split('?')[0] ?? '/';
  if (incoming.method === 'GET' && path === '/__fixture/status') {
    const { presence } = fixture.endpoint;
    const lease = presence.record()?.lease;
    const identity = presence.current_identity();
    outgoing.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      candidate,
      managed_root: managedRoot,
      puts,
      lease: identity ? {
        revision: identity.application_revision,
        protocol: identity.protocol_version,
        spool: identity.spool_format_version,
        generation: identity.connection_generation,
        handoff: lease?.manager_workspace_handoff ?? null,
        present: presence.is_present(),
      } : null,
    }));
    return;
  }
  const headers = { ...incoming.headers, 'tailscale-user-login': ingressLogin };
  const local = request(new URL(fixture.address), {
    path: incoming.url,
    method: incoming.method,
    headers,
  }, (response) => {
    if (incoming.method === 'PUT' && path.startsWith('/api/executor/ticket-files/')) {
      puts.push({ path, status: response.statusCode });
    }
    outgoing.writeHead(response.statusCode, response.headers);
    response.pipe(outgoing);
  });
  local.on('error', () => outgoing.destroy());
  incoming.on('error', () => local.destroy());
  outgoing.on('close', () => local.destroy());
  incoming.pipe(local);
});
proxy.listen(Number(portArgument), '127.0.0.1');
await once(proxy, 'listening');
await writeFile(join(root, 'pid'), String(process.pid) + '\n');
await writeFile(join(root, 'inputs', 'machine-credential.json'), JSON.stringify({ credential }) + '\n', { mode: 0o600 });
await writeFile(join(root, 'ready'), JSON.stringify({ candidate, origin, home: fixture.address, managedRoot }) + '\n');

async function stop() {
  proxy.close();
  proxy.closeAllConnections();
  await fixture.stop();
  process.exitCode = 0;
}
process.once('SIGTERM', () => { void stop(); });
process.once('SIGINT', () => { void stop(); });
