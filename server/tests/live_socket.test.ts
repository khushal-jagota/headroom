import Fastify, { type FastifyRequest } from 'fastify';
import { once } from 'node:events';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import WebSocket from 'ws';
import { requestOrigin } from '../core/http/origin.ts';
import { installMiddleware } from '../core/http/middleware.ts';
import { requestContext } from '../core/authority/identity.ts';
import { fixture } from './ticket_fixture.ts';
import { SignalPublicationCoordinator } from '../conversation/publication/coordinator.ts';
import { createSignalNavigationRuntime } from '../navigation/index.ts';
import { registerArea } from '../core/authority/register.ts';
import { buildClock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import { ChangeSignal } from '../core/changes/index.ts';
import type { StreamCloseRecord } from '../core/http/live_streams/records.ts';
import { MINIMUM_SUPPORTED_BUILD } from '../ios_compatibility/policy.ts';
import { LiveSubscriptions } from '../live_updates/registry.ts';
import { install_live_socket } from '../live_updates/socket.ts';
import type { LiveEnvelope } from '../live_updates/contracts.ts';
import type { CurrentViewSnapshot } from '../../web/src/lib/navigation/contracts.ts';

// Distinct gap: no test opened a real WebSocket on the real admission, the navigation producer
// and the close record. This host is the navigation admission test's host plus the live socket.
// It needs no browser, because the Mac 1 proof already covered the network path.
const LOGIN = 'owner@example.test';
const WEB_ORIGIN = 'https://panels.example.test';
const view = JSON.stringify({
  projection_version: 8,
  scope_generation: 1,
  locale: 'en-US',
  selected: { kind: 'chief', id: 'chief' },
  selected_conversation_id: null,
  windows: [],
});
const browser = { kind: 'browser', device_id: 'tab-one', version: '1' };

let app: ReturnType<typeof Fastify>;
let changes: ChangeSignal;
let navigation: ReturnType<typeof createSignalNavigationRuntime>;
let producer: SignalPublicationCoordinator;
let address: string;
const closes: StreamCloseRecord[] = [];

beforeEach(async () => {
  closes.length = 0;
  let attached = false;
  const database = fixture({
    commitSteps: [
      (tx) => producer?.finalize_signal(tx),
      (tx) => {
        if (attached) navigation.navigationCommitStep(tx);
      },
    ],
  });
  database.write((tx) => {
    tx.run("INSERT INTO navigation_meta VALUES(1,'source',7,'view-epoch',0)");
    tx.run('INSERT INTO chief_page(singleton) VALUES(1)');
  });
  producer = new SignalPublicationCoordinator({ database, require_runtime_ownership: () => {} });
  producer.bind_runtime(() => null);
  producer.initialize();
  navigation = createSignalNavigationRuntime(producer);
  navigation.attach();
  attached = true;
  const config = loadConfig(undefined, {
    PLAN_TEST_MODE: '1',
    PLAN_TRUSTED_INGRESS_PROVIDER: 'tailscale',
    PLAN_TRUSTED_INGRESS_ALLOWED_LOGIN: LOGIN,
    PLAN_TRUSTED_INGRESS_CANONICAL_ORIGIN: WEB_ORIGIN,
  });
  const clock = buildClock(config);
  changes = new ChangeSignal();
  const subscriptions = new LiveSubscriptions();
  app = Fastify({ forceCloseConnections: true });
  installMiddleware(app, config);
  app.post('/api/chief/conversation/send', async (request: FastifyRequest) => ({
    principal: requestContext(request).principal.kind,
    body: request.body,
  }));
  app.get('/api/artifact-catalog/ticket/example', async (request: FastifyRequest) => ({
    origin: requestOrigin(request),
  }));
  install_live_socket(app, {
    config,
    database,
    clock,
    changes,
    subscriptions,
    stream_close_sink: (record) => closes.push(record),
  });
  registerArea(
    app,
    { prefix: '/api/navigation/view', routes: navigation.routes },
    { database, config, clock, signalAuthority: producer, live_subscriptions: subscriptions },
  );
  await app.ready();
  await navigation.start();
  address = (await app.listen({ host: '127.0.0.1', port: 0 })).replace('http', 'ws');
});
afterEach(async () => {
  await app.close();
  navigation.close();
});

const headers = (extra: Record<string, string> = {}) => ({
  'Tailscale-User-Login': LOGIN,
  ...extra,
});
/** Collects every frame in order, so that a test reads them with their sequence numbers. */
function connect(extra: Record<string, string> = headers(), identity: object = browser) {
  const socket = new WebSocket(address + '/api/live', { headers: extra });
  const frames: LiveEnvelope[] = [];
  const waiting: Array<() => void> = [];
  socket.on('message', (data) => {
    frames.push(JSON.parse(String(data)) as LiveEnvelope);
    waiting.splice(0).forEach((wake) => wake());
  });
  const next = async (index: number): Promise<LiveEnvelope> => {
    while (frames.length <= index) await new Promise<void>((resolve) => waiting.push(resolve));
    return frames[index]!;
  };
  const closed = once(socket, 'close').then(([code]) => code as number);
  const hello = async () => {
    await once(socket, 'open');
    socket.send(JSON.stringify({ op: 'hello', client: identity }));
  };
  return { socket, frames, next, closed, hello };
}
async function refusal(extra: Record<string, string>): Promise<number> {
  const socket = new WebSocket(address + '/api/live', { headers: extra });
  const [, response] = await once(socket, 'unexpected-response');
  return (response as { statusCode: number }).statusCode;
}

test('the upgrade needs the login and an allowed origin, and a socket with no origin is native', async () => {
  expect(await refusal({})).toBe(403);
  expect(await refusal(headers({ Origin: 'https://evil.example.test' }))).toBe(403);
  for (const origin of [WEB_ORIGIN, 'panels://app', undefined]) {
    const client = connect(
      headers(
        origin ? { Origin: origin, Host: 'panels.example.test', 'X-Forwarded-Proto': 'https' } : {},
      ),
    );
    await client.hello();
    expect(await client.next(0)).toMatchObject({ kind: 'ready', data: { requests: !!origin } });
    if (origin) {
      // The upgrade alone cannot prove that the write goes through HTTP admission.
      const request = {
        op: 'request',
        path: '/api/chief/conversation/send',
        body: '{"text":"hello"}',
      };
      client.socket.send(JSON.stringify({ ...request, id: 1, sha: 'stale-screens' }));
      expect(await client.next(1)).toMatchObject({
        kind: 'response',
        data: { id: 1, status: 409, refused: true },
      });
      client.socket.send(JSON.stringify({ ...request, id: 2 }));
      const answer = (await client.next(2)).data as { status: number; body: string };
      expect(answer.status).toBe(200);
      expect(JSON.parse(answer.body)).toEqual({ principal: 'owner', body: { text: 'hello' } });
      // Absolute artifact links count only when the catalog sees the same origin as HTTP.
      const path = '/api/artifact-catalog/ticket/example?limit=1';
      client.socket.send(JSON.stringify({ op: 'request', path, id: 3 }));
      const summary = (await client.next(3)).data as { body: string; digest: string };
      expect(JSON.parse(summary.body)).toEqual({ origin: WEB_ORIGIN });
      client.socket.send(JSON.stringify({ op: 'request', path, id: 4, known: summary.digest }));
      expect((await client.next(4)).data).toMatchObject({ status: 304, body: '' });
    }
    client.socket.close();
    await client.closed;
  }
});

// Distinct gap: the other tests never read the negotiated extension, so a lost compression option
// would pass them all. The size limit is proven on a scratch server, because no fixture frame is large.
test('compression is offered to a client that asks, and a client that does not ask works plain', async () => {
  const asks = connect();
  await asks.hello();
  expect((await asks.next(0)).kind).toBe('ready');
  expect(asks.socket.extensions).toContain('permessage-deflate');
  asks.socket.close();
  await asks.closed;

  const plain = new WebSocket(address + '/api/live', {
    headers: headers(),
    perMessageDeflate: false,
  });
  await once(plain, 'open');
  const ready = once(plain, 'message');
  plain.send(JSON.stringify({ op: 'hello', client: browser }));
  expect(JSON.parse(String((await ready)[0])).kind).toBe('ready');
  expect(plain.extensions).toBe('');
  plain.close();
});

test('the first frame refuses invalid identities and outdated desktop and iPhone clients', async () => {
  const bad = connect();
  await once(bad.socket, 'open');
  bad.socket.send('{"op":"subscribe"}');
  expect(await bad.closed).toBe(4003);
  const old = connect(headers(), {
    kind: 'desktop',
    device_id: 'mac',
    version: '1',
    bridge_version: 1,
  });
  await old.hello();
  expect(await old.closed).toBe(4001);

  const iphone = { kind: 'ios', device_id: 'phone', version: '1' };
  const outdated = connect(headers(), { ...iphone, build: MINIMUM_SUPPORTED_BUILD - 1 });
  await outdated.hello();
  expect(await outdated.closed).toBe(4001);
  expect(outdated.frames).toEqual([]);

  const supported = connect(headers(), { ...iphone, build: MINIMUM_SUPPORTED_BUILD });
  await supported.hello();
  expect((await supported.next(0)).kind).toBe('ready');
  supported.socket.close();
  await supported.closed;
});

test('a subscription carries the snapshot, a failed one leaves the socket open, and the close is recorded', async () => {
  const read = await fetch(
    `${address.replace('ws', 'http')}/api/navigation/view/snapshot?view=${encodeURIComponent(view)}`,
    { headers: headers(), signal: AbortSignal.timeout(5000) },
  );
  const old = await read.json();

  const client = connect();
  await client.hello();
  expect(await client.next(0)).toMatchObject({ seq: 1, sub: null, kind: 'ready' });
  client.socket.send(
    JSON.stringify({ op: 'subscribe', id: 'nav', kind: 'navigation', params: { view } }),
  );
  const snapshot = await client.next(1);
  expect(snapshot).toMatchObject({ seq: 2, sub: 'nav', kind: 'snapshot' });
  expect(snapshot.data).toEqual(old);

  client.socket.send(
    JSON.stringify({ op: 'subscribe', id: 'bad', kind: 'navigation', params: {} }),
  );
  expect(await client.next(2)).toMatchObject({
    seq: 3,
    sub: 'bad',
    kind: 'ended',
    data: { status: 422 },
  });
  changes.emit();
  expect(await client.next(3)).toMatchObject({ seq: 4, sub: null, kind: 'change' });

  client.socket.close();
  expect(await client.closed).toBe(1005);
  await vi.waitFor(() =>
    expect(closes.at(-1)).toMatchObject({
      route: '/api/live',
      client_kind: 'browser',
      device_id: 'tab-one',
      closed_by: 'peer',
      close_code: 1005,
      last_sequence: 4,
    }),
  );
});

test('a stopping server closes its sockets with "server restarting"', async () => {
  const client = connect();
  await client.hello();
  await client.next(0);
  const closing = app.close();
  expect(await client.closed).toBe(4002);
  await closing;
  expect(closes.at(-1)).toMatchObject({ closed_by: 'server_pre_close', close_code: 4002 });
});

// Distinct gap: a permit assertion cannot prove that the real delivery ends. The producer is
// revoked for real, and the same host then admits a fresh snapshot after reattachment.
test('revoking the producer ends an open navigation subscription and reattachment admits a fresh snapshot', async () => {
  const client = connect();
  await client.hello();
  await client.next(0);
  const subscribe = (id: string) =>
    client.socket.send(
      JSON.stringify({ op: 'subscribe', id, kind: 'navigation', params: { view } }),
    );
  subscribe('before');
  const old = (await client.next(1)).data as CurrentViewSnapshot;
  producer.invalidate('detached');
  expect(await client.next(2)).toMatchObject({ sub: 'before', kind: 'ended' });
  expect(() => producer.validate(old.authority)).toThrow();
  navigation.close();
  navigation.attach();
  subscribe('after');
  const fresh = (await client.next(3)).data as CurrentViewSnapshot;
  expect(fresh.mode).toBe('current');
  expect(fresh.authority.permit.installation_id).not.toBe(old.authority.permit.installation_id);
  expect(fresh.authority.delivery_session_id).toBe(old.authority.delivery_session_id);
});

// Distinct gap: a scope change used to open a new subscription and resend every row. This proves,
// on the real socket and delivery, that the same subscription answers with only the rows it lacks.
test('a scope change on an open navigation subscription answers with a rescope, not a snapshot', async () => {
  const client = connect();
  await client.hello();
  await client.next(0);
  client.socket.send(
    JSON.stringify({ op: 'subscribe', id: 'nav', kind: 'navigation', params: { view } }),
  );
  const first = (await client.next(1)).data as CurrentViewSnapshot;
  expect(first.content.records.length).toBeGreaterThan(0);
  const next = JSON.stringify({
    ...JSON.parse(view),
    scope_generation: 2,
    windows: [
      {
        section: 'rail_parents',
        owner: null,
        group: 'all',
        child_filter: 'all',
        anchor: null,
        direction: 'after',
        limit: 60,
      },
    ],
  });
  client.socket.send(JSON.stringify({ op: 'rescope', id: 'nav', params: { view: next } }));
  const rescope = await client.next(2);
  expect(rescope).toMatchObject({ sub: 'nav', kind: 'rescope' });
  const data = rescope.data as {
    scope_generation: number;
    view_id: string;
    previous_content_version: string;
    upserts: Array<{ kind: string; id: string }>;
  };
  expect(data.scope_generation).toBe(2);
  expect(data.view_id).not.toBe(first.view_id);
  expect(data.previous_content_version).toBe(first.content_version);
  const held = new Set(first.content.records.map((row) => `${row.kind}:${row.id}`));
  expect(data.upserts.filter((row) => held.has(`${row.kind}:${row.id}`))).toEqual([]);
  // Unchanged windows stay with the client. A scope that repeats itself sends no window.
  client.socket.send(
    JSON.stringify({
      op: 'rescope',
      id: 'nav',
      params: { view: JSON.stringify({ ...JSON.parse(next), scope_generation: 3 }) },
    }),
  );
  const repeat = (await client.next(3)).data as {
    window_order: string[];
    windows: unknown[];
    upserts: unknown[];
  };
  expect(repeat).toMatchObject({ windows: [], upserts: [] });
  expect(repeat.window_order).toHaveLength(1);

  // A refused scope ends only that subscription, with the status a subscribe would get.
  client.socket.send(JSON.stringify({ op: 'rescope', id: 'nav', params: {} }));
  expect(await client.next(4)).toMatchObject({ sub: 'nav', kind: 'ended', data: { status: 422 } });
  changes.emit();
  expect(await client.next(5)).toMatchObject({ sub: null, kind: 'change' });
});
