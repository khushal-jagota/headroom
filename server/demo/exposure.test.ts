import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import BetterSqlite3 from 'better-sqlite3';
import WebSocket from 'ws';
import type { StartedServer } from '../core/start.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import { DEMO_REFUSAL_MESSAGE, DEMO_REQUEST_BURST } from './exposure.ts';
import { demoConfig, startDemoHome } from './home.ts';

const dir = mkdtempSync(join(tmpdir(), 'panels-demo-'));
const config = demoConfig(dir, 0, 'a'.repeat(40));
let server: StartedServer;
let now = 0;
let ticketID: string;
const conversation = '/api/conversation/conversations/demo-opening-schedule';
const measureSource = '/api/measure-sources/demo';
const notification = '/api/notifications';
const decision = () => `/api/tickets/${ticketID}/decision-operations/demo:approval`;

function request(method: string, url: string, body?: unknown) {
  return fetch(server.address + url, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
}

beforeAll(async () => {
  server = await startDemoHome(config, undefined, () => now);
  const review = await (await request('GET', '/api/review/queue')).json();
  ticketID = review.entries[0].id;
});
afterAll(async () => {
  try {
    await server?.close({ deadline: performance.now() / 1000 + 5 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

type RouteCase = readonly [method: string, path: string, body?: object];
const refused: Record<string, readonly RouteCase[]> = {
  'machine registration and credential issuance': [
    ['POST', '/api/machines', { name: 'New Mac' }],
    ['POST', '/api/machines/join-command', { name: 'New Mac' }],
    ['POST', `/api/machines/${HOME_MACHINE_ID}/credential`, { name: 'New Mac' }],
    ['PATCH', `/api/machines/${HOME_MACHINE_ID}`, { name: 'New Mac' }],
    ['POST', '/api/executor/credential', {}],
    ['POST', '/api/executor/lease', {}],
    ['GET', '/api/executor/commands'],
  ],
  'Measure Source creation, script changes, execution, scheduling, and resolver': [
    ['POST', '/api/measure-sources', { name: 'Demo source' }],
    ['PUT', measureSource + '/script', { text: 'sample', expected_revision: 1 }],
    ['POST', measureSource + '/runs', { mode: 'test', expected_script_revision: 1 }],
    ['PUT', measureSource + '/schedule', { enabled: true, expected_revision: 1 }],
    [
      'PUT',
      measureSource + '/responsible',
      { responsible: null, expected_responsibility_revision: 1 },
    ],
  ],
  'preview preparation, publication, and proxying': [
    ['POST', '/api/previews/prepare', { ticket_id: 'ticket' }],
    ['POST', '/api/previews/register', { ticket_id: 'ticket', port: 18867 }],
    ['GET', '/dev/tickets/ticket/generation/index.html'],
    ['DELETE', '/api/previews'],
  ],
  'credential store, requests, lookup, and executor resolution': [
    ['GET', '/api/credentials'],
    [
      'POST',
      '/api/credentials',
      { scheme: 'local', name: 'Test', auth_kind: 'bearer', secret: 'sample' },
    ],
    ['PUT', '/api/credentials/sample/secret', { expected_revision: 1, secret: 'sample' }],
    ['PATCH', '/api/credentials/sample', { name: 'Sample', expected_revision: 1 }],
    ['DELETE', '/api/credentials/sample'],
    ['POST', '/api/credentials/requests', {}],
    ['GET', '/api/credentials/requests/sample'],
    ['POST', '/api/credentials/requests/sample/save', {}],
    ['POST', '/api/credentials/requests/sample/retry-delivery', {}],
    ['GET', '/api/executor/backend-secrets/sample'],
  ],
  'updates, installation, and retries': [
    ['GET', '/api/updates'],
    ['POST', '/api/updates/install', { app_sha: 'a'.repeat(40) }],
    ['POST', '/api/updates/attempts/sample/retry', {}],
    ['POST', '/api/updates/attempts/sample/retry-mac', {}],
    ['POST', '/api/updates/attempts/sample/machines/sample/retry', {}],
    ['POST', '/api/executor/update/authorize', {}],
  ],
  'push destinations, APNs device registration, and activity delivery': [
    [
      'POST',
      notification + '/subscriptions',
      { endpoint: 'https://example.invalid/push', keys: { p256dh: 'sample', auth: 'sample' } },
    ],
    ['DELETE', notification + '/subscriptions/sample'],
    ['POST', notification + '/apns/devices', {}],
    ['DELETE', notification + '/apns/devices', {}],
    ['POST', notification + '/apns/live-activity', {}],
    ['GET', notification + '/desktop'],
  ],
  'attachment transfers, download routes, file edits, and catalog access': [
    ['PUT', '/api/message-attachments', {}],
    ['POST', '/api/conversation/video-uploads', {}],
    ['PUT', '/api/conversation/video-uploads/sample/bytes', {}],
    ['GET', conversation + '/files/sample'],
    ['GET', '/files/tickets/ticket/artifacts/example.md'],
    ['PUT', '/files/managers/manager/example.md', {}],
    ['GET', '/files/chief/example.md'],
    ['GET', '/api/artifact-catalog/ticket/ticket'],
  ],
  'skill writes and worker installation settings': [
    ['POST', '/api/skills/apply', {}],
    ['PATCH', '/api/skills/panels', { text: 'sample' }],
    ['PUT', '/api/skills/panels/files', {}],
    ['DELETE', '/api/skills/panels'],
    ['POST', '/api/worker-types', {}],
  ],
  'Worker and agent execution, including message and recap delivery': [
    ['POST', '/api/tickets', { title: 'New Ticket' }],
    ['POST', '/api/tickets/{ticket}/restart-worker', {}],
    ['POST', '/api/tickets/{ticket}/conversation/send', { message: 'Hello' }],
    ['POST', '/api/managers/sample/conversation/send', { message: 'Hello' }],
    ['POST', '/api/chief/conversation/send', { message: 'Hello' }],
    ['POST', conversation + '/send', { message: 'Hello' }],
    ['POST', '/api/messages/send', { target: { kind: 'chief', id: 'chief' }, message: 'Hello' }],
    ['POST', '/api/recap-requests', {}],
  ],
  'outbound requests through server move, provider operations, or transcription': [
    ['POST', `/api/machines/${HOME_MACHINE_ID}/move`, { server_url: 'https://example.invalid' }],
    ['POST', '/api/executor/server-move/held/probe', {}],
    ['POST', '/api/work-moves/everything', {}],
    [
      'POST',
      '/api/projects',
      { name: 'Example', repository_url: 'https://example.invalid/example' },
    ],
    ['GET', '/api/conversation/backends?refresh=true'],
    ['POST', '/api/conversation/backends/refresh', {}],
    ['POST', '/api/conversation/backends/codex/update', {}],
    ['POST', '/api/conversation/backends/codex/sign-in', {}],
    [
      'POST',
      '/api/conversation/backends/codex/sign-in/sample/return-url',
      { url: 'https://example.invalid' },
    ],
    ['POST', '/api/conversation/usage/rates/refresh', {}],
    ['POST', '/api/conversation/voice-transcriptions', {}],
  ],
  'conversation file search, diagnostics, and desktop screen snapshots': [
    ['GET', '/api/conversation/search?query=sample'],
    ['POST', '/api/client-events', {}],
    ['GET', '/api/vps-metrics/processes'],
    ['GET', '/api/screens/' + 'a'.repeat(64)],
  ],
};

test.each(Object.entries(refused))('anonymous owner cannot use %s', async (_label, routes) => {
  for (const [method, path, body] of routes) {
    const response = await request(method, path.replace('{ticket}', ticketID), body);
    expect(response.status, `${method} ${path}`).toBe(404);
    expect(await response.json(), `${method} ${path}`).toEqual({
      error: { code: 'unavailable_in_this_home', message: DEMO_REFUSAL_MESSAGE },
    });
  }
});

test('the demo has no Apple keys or machine credentials and serves offline machine status', async () => {
  vi.stubEnv('PLAN_APNS_KEY_PATH', join(dir, 'synthetic-key.p8'));
  vi.stubEnv('PLAN_APNS_KEY_ID', 'EXAMPLEKEY');
  vi.stubEnv('PLAN_APNS_TEAM_ID', 'EXAMPLETEAM');
  try {
    expect(demoConfig(dir, 0, 'a'.repeat(40)).apns).toBeNull();
    expect(existsSync(config.credential_key_path)).toBe(false);
    const database = new BetterSqlite3(config.db_path, { readonly: true });
    try {
      expect(database.prepare('SELECT * FROM machine_executor_credentials').all()).toEqual([]);
      expect(database.prepare('SELECT * FROM credentials').all()).toEqual([]);
    } finally {
      database.close();
    }
    const status = await request('GET', '/api/machines');
    expect(status.status).toBe(200);
    expect((await status.json()).machines).toMatchObject([{ is_home: true, available: false }]);
  } finally {
    vi.unstubAllEnvs();
  }
});

test('the iPhone Manager screen can read its page and workspace', async () => {
  const managers = await request('GET', '/api/managers?detail=summary');
  const managerID = (await managers.json()).managers[0].id;
  for (const path of [
    `/api/managers/${managerID}/page`,
    `/api/managers/${managerID}/page/readings?part=0&chart_ranges=%7B%7D`,
    `/api/managers/${managerID}/workspace`,
    `/api/managers/${managerID}/workspace-content`,
    '/api/headlines',
    '/api/resource-body?key=%2Fapi%2Fheadlines',
  ]) {
    const response = await request('GET', path);
    expect(response.status, path).toBe(200);
    await response.body?.cancel();
  }
});

// Risk: the phone reads a Manager's Ticket lists as resources. A refused key, or a body that is not
// the list read, leaves the sample home's Manager page empty or wrong.
test('a Manager page reads its Ticket lists as resources with the list body', async () => {
  const managers = await request('GET', '/api/managers?detail=summary');
  const managerID = (await managers.json()).managers[0].id;
  for (const filter of ['is_backlogged=false', 'include_terminal=true&stage=done']) {
    const key = `/api/tickets?detail=summary&limit=30&offset=0&${filter}&manager_kind=manager&manager_id=${managerID}`;
    const resource = await request('GET', '/api/resource-body?key=' + encodeURIComponent(key));
    expect(resource.status, key).toBe(200);
    const plain = await request('GET', key);
    expect((await resource.json()).body, key).toEqual(await plain.json());
  }
});

test('resource reads cannot reopen credential or Measure Source routes', async () => {
  for (const key of [
    '/api/credentials',
    measureSource,
    '/api/conversation/backends?refresh=true',
  ]) {
    const response = await request('GET', '/api/resource-body?key=' + encodeURIComponent(key));
    expect(response.status).toBe(404);
    await response.body?.cancel();
  }
  expect((await request('GET', '/api/resource-body?key=%2Fapi%2Freview%2Fqueue')).status).toBe(200);
});

test('Review accepts a text approval but refuses attachments and oversized bodies', async () => {
  const approval = {
    decision: 'approve',
    field: 'what_changes',
    proposal_id: 1,
    next_ceiling: 'needs_implementation',
    next_holder: { kind: 'owner', id: 'owner' },
  };
  const attached = await request('POST', decision(), {
    ...approval,
    attachments: [
      { piece: 'file', file_name: 'note.txt', media_type: 'text/plain', data: 'c2FtcGxl' },
    ],
  });
  expect(attached.status).toBe(403);
  const oversized = await request('POST', decision(), {
    ...approval,
    message: 'x'.repeat(64 * 1024),
  });
  expect(oversized.status).toBe(413);
  const accepted = await request('POST', decision(), { ...approval, attachments: [] });
  expect((await accepted.json()).receipt.outcome).toBe('applied');
});

test('live connections and subscriptions stop at sixteen', async () => {
  const sockets: WebSocket[] = [];
  const address = server.address.replace('http:', 'ws:') + '/api/live';
  try {
    for (let count = 0; count <= 16; count++) {
      const socket = new WebSocket(address);
      sockets.push(socket);
      const status = await new Promise<number | undefined>((resolve, reject) => {
        socket.once('error', reject);
        socket.once('open', () => resolve(101));
        socket.once('unexpected-response', (_request, response) => {
          response.resume();
          resolve(response.statusCode);
        });
      });
      expect(status).toBe(count < 16 ? 101 : 429);
    }
    const socket = sockets[0]!;
    const limit = new Promise<number>((resolve) => {
      socket.on('message', (message) => {
        const frame = JSON.parse(String(message));
        if (frame.kind === 'ended' && frame.sub === 'view-16') resolve(frame.data.status);
      });
    });
    socket.send(
      JSON.stringify({
        op: 'hello',
        client: { kind: 'browser', device_id: 'demo-test', version: '1' },
      }),
    );
    const view = JSON.stringify({
      projection_version: 8,
      scope_generation: 1,
      locale: 'en-US',
      selected: { kind: 'chief', id: 'chief' },
      selected_conversation_id: null,
      windows: [],
    });
    for (let count = 0; count <= 16; count++) {
      socket.send(
        JSON.stringify({
          op: 'subscribe',
          kind: 'navigation',
          id: `view-${count}`,
          params: { view },
        }),
      );
    }
    expect(await limit).toBe(429);
  } finally {
    for (const socket of sockets) socket.terminate();
  }
});

test('the request budget rejects HTTP and WebSocket traffic and refills', async () => {
  now += 60_000;
  for (let count = 0; count < DEMO_REQUEST_BURST; count++) {
    const health = await request('GET', '/api/health?expected_sha=' + 'a'.repeat(40));
    expect(health.status).toBe(200);
    await health.body?.cancel();
  }
  const rejected = await request('GET', '/api/health?expected_sha=' + 'a'.repeat(40));
  expect(rejected.status).toBe(429);
  expect(rejected.headers.get('retry-after')).toBe('1');
  await rejected.body?.cancel();
  const upgrade = await new Promise<number | undefined>((resolve, reject) => {
    const socket = new WebSocket(server.address.replace('http:', 'ws:') + '/api/live');
    socket.once('error', reject);
    socket.once('open', () => {
      socket.close();
      reject(new Error('Upgrade exceeded the budget'));
    });
    socket.once('unexpected-response', (_request, response) => {
      response.resume();
      resolve(response.statusCode);
    });
  });
  expect(upgrade).toBe(429);
  now += 50;
  const admitted = await request('GET', '/api/health?expected_sha=' + 'a'.repeat(40));
  expect(admitted.status).toBe(200);
  await admitted.body?.cancel();
});
