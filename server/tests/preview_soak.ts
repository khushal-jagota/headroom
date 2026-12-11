/**
 * Private two-machine preview soak. It never contacts the live home: it starts a private home,
 * a private TLS front door on 127.0.0.1, and a real executor on VPS 1 (and on Mac 1 over an SSH
 * reverse tunnel). Busy scripted Workers run on each machine while previews are sampled every
 * 2 seconds over HTTP and a WebSocket echo, then restart and loss cases run.
 *
 * From server/:
 *   PREVIEW_SOAK_ROOT=$TMPDIR/preview-repro/<fresh-name>   (must not exist; keep it short)
 *   PREVIEW_SOAK_REVISION=$(git rev-parse HEAD)
 *   PREVIEW_SOAK_SECONDS=3600 PREVIEW_SOAK_COUNT=4 PREVIEW_SOAK_WORKERS=3
 *   PREVIEW_SOAK_REQUIRE_SUCCESS=1                          (exit 1 on any failure)
 *   PREVIEW_SOAK_MAC_ROOT=/Users/<user>/preview-soak.<id>  (a copy of this checkout with server deps)
 *   PREVIEW_SOAK_MAC_SSH=<user>@<Mac 1 tailnet address>   (runs under with-heavy-slot and caffeinate)
 *   PREVIEW_SOAK_CONTROL=disarm                             (control only: clear the stale pool timer)
 *   node tests/preview_soak.ts
 * Events print as JSON lines. The full trace is <root>/trace.jsonl.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import { request as httpRequest, type Server as HttpServer } from 'node:http';
import { createServer as httpsServer, request as httpsRequest } from 'node:https';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import type { AddressInfo } from 'node:net';
import { createInterface } from 'node:readline';
import type { Duplex } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import WebSocket from 'ws';
import { run } from '../cli/main.ts';
import { createDatabaseFromSeed } from '../core/database/index.ts';
import type { ApplicationSchemaSeed } from '../core/database/contracts.ts';
import { register_test_root } from '../core/test_paths.ts';
import {
  startServer,
  type ConversationCompositionContext,
  type StartedServer,
} from '../core/start.ts';
import { open_executor_link, type ExecutorLinkListener } from '../core/http/executor_link.ts';
import { OWNER } from '../core/contracts.ts';
import { bootstrap_application } from '../environments/bootstrap.ts';
import { create_test_environment_runtime } from '../environments/testing/composition.ts';
import { HomeExecutorRegistry } from '../executor/registry.ts';
import { HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import {
  issue_home_machine_credential,
  issue_original_credential,
} from '../machines/executor_credentials.ts';
import { seed_original_mac_rows } from '../machines/testing/original_mac.ts';
import { compose_production_backends } from '../lifecycle/production_bindings.ts';
import { for_every_built_in_backend, registry_of_factories } from '../drivers/testing/registry.ts';
import { create_production_conversation_core } from '../lifecycle/production.ts';
import { create_backend_runtime } from '../conversation/snapshot/composition.ts';
import type { SqliteProcessConversationSystem } from '../conversation/system.ts';
import {
  ConversationRoleMaterials,
  ConversationStartRequest,
  WorkspacePathPolicy,
} from '../conversation/contracts.ts';
import { text_message_content } from '../conversation/message_content.ts';
import { apply } from '../tickets/core/apply.ts';
import { issue_launch_token } from '../agent_identity/data.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';

const workspace = realpathSync(new URL('../../', import.meta.url));
const root = resolve(process.env.PREVIEW_SOAK_ROOT!);
assert.ok(
  [join(workspace, 'data', 'preview-repro'), join(tmpdir(), 'preview-repro')].some((allowed) =>
    root.startsWith(allowed + '/'),
  ),
);
assert.ok(!existsSync(root), 'Use a fresh private soak directory');
mkdirSync(root, { mode: 0o700, recursive: true });
assert.equal(process.platform, 'linux');
const unregister = register_test_root(root);
const dbPath = join(root, 'home.db');
const dir = openSync(root, 'r');
// A real path: the executor opens its folders without following links, so a /proc fd path fails.
const socketPath = join(root, 'executor-link', 'server.sock');
assert.ok(socketPath.length < 100, 'The executor socket path must fit the Unix limit');
const tracePath = join(root, 'trace.jsonl');
const begin = performance.now();
function trace(event: string, fields: object = {}) {
  const value = {
    at: new Date().toISOString(),
    elapsedMs: Math.round(performance.now() - begin),
    event,
    ...fields,
  };
  appendFileSync(tracePath, JSON.stringify(value) + '\n');
  if (event !== 'sample' && event !== 'executor-log')
    process.stdout.write(JSON.stringify(value) + '\n');
}
const revision = process.env.PREVIEW_SOAK_REVISION!;
assert.match(revision, /^[a-f0-9]{40}$/);
const duration = Number(process.env.PREVIEW_SOAK_SECONDS ?? 120);
const count = Number(process.env.PREVIEW_SOAK_COUNT ?? 3);
const loadWorkers = Number(process.env.PREVIEW_SOAK_WORKERS ?? 2);
const requireSuccess = process.env.PREVIEW_SOAK_REQUIRE_SUCCESS === '1';
const macRoot = process.env.PREVIEW_SOAK_MAC_ROOT;
const sshHost = process.env.PREVIEW_SOAK_MAC_SSH;
const sshKeyAlias = process.env.PREVIEW_SOAK_MAC_KEY_ALIAS;
const sshArgs = [
  '-o',
  'BatchMode=yes',
  '-o',
  'ConnectTimeout=5',
  '-o',
  'StrictHostKeyChecking=yes',
  ...(sshKeyAlias ? ['-o', 'HostKeyAlias=' + sshKeyAlias] : []),
];
if (macRoot) {
  assert.match(macRoot, /^\/Users\/[a-zA-Z0-9._-]+\/preview-soak\.[a-zA-Z0-9]+$/);
  assert.ok(sshHost);
}
const machines = [
  { name: 'VPS 1', id: HOME_MACHINE_ID },
  ...(macRoot ? [{ name: 'Mac 1', id: ORIGINAL_MAC_MACHINE_ID }] : []),
];
const login = 'private-preview@example.test';
const replyLimit = 1024 * 1024;
const key = join(root, 'tls-key.pem'),
  certificate = join(root, 'tls-cert.pem');
execFileSync(
  'openssl',
  [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-subj',
    '/CN=127.0.0.1',
    '-addext',
    'subjectAltName=IP:127.0.0.1',
    '-keyout',
    key,
    '-out',
    certificate,
  ],
  { stdio: 'ignore' },
);

let target: string | null = null;
const relaySockets = new Map<string, Duplex>();
const proxy = httpsServer(
  { key: readFileSync(key), cert: readFileSync(certificate) },
  (incoming, outgoing) => {
    if (!target) {
      outgoing.writeHead(503).end('Private home is restarting');
      return;
    }
    const upstream = httpRequest(
      new URL(incoming.url!, target),
      {
        method: incoming.method,
        headers: { ...incoming.headers, 'tailscale-user-login': login },
      },
      (reply) => {
        outgoing.writeHead(reply.statusCode!, reply.headers);
        reply.pipe(outgoing);
      },
    );
    upstream.on('error', () => {
      if (!outgoing.headersSent) outgoing.writeHead(503);
      outgoing.end();
    });
    outgoing.on('close', () => upstream.destroy());
    incoming.pipe(upstream);
  },
);
proxy.on('upgrade', (incoming, client, head) => {
  if (!target) {
    client.destroy();
    return;
  }
  const upstream = httpRequest(new URL(incoming.url!, target), {
    method: incoming.method,
    headers: { ...incoming.headers, 'tailscale-user-login': login },
  });
  upstream.on('upgrade', (reply, socket, buffered) => {
    const generation = /^\/api\/executor\/previews\/([0-9a-f]{32})\/connect/.exec(
      incoming.url!,
    )?.[1];
    if (generation) relaySockets.set(generation, client);
    client.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        reply.rawHeaders.reduce(
          (out, part, index) => out + part + (index % 2 ? '\r\n' : ': '),
          '',
        ) +
        '\r\n',
    );
    if (buffered.length) client.write(buffered);
    if (head.length) socket.write(head);
    client.pipe(socket).pipe(client);
    socket.once('close', () => client.destroy());
    client.once('close', () => {
      socket.destroy();
      if (generation) relaySockets.delete(generation);
    });
    socket.on('error', () => client.destroy());
  });
  upstream.on('response', (reply) => {
    reply.resume();
    client.destroy();
  });
  upstream.on('error', () => client.destroy());
  client.on('error', () => upstream.destroy());
  upstream.end();
});
await new Promise<void>((ready) => proxy.listen(0, '127.0.0.1', ready));
const tlsPort = (proxy.address() as AddressInfo).port;
const origin = 'https://127.0.0.1:' + tlsPort;
Object.assign(process.env, {
  PLAN_TEST_MODE: '1',
  PLAN_DB_PATH: dbPath,
  PLAN_PORT: '0',
  PLAN_APP_ROOT: workspace,
  PLAN_APP_SHA: revision,
  PLAN_EXECUTOR_ID: 'test-executor',
  PLAN_TRUSTED_INGRESS_PROVIDER: 'tailscale',
  PLAN_TRUSTED_INGRESS_ALLOWED_LOGIN: login,
  PLAN_TRUSTED_INGRESS_CANONICAL_ORIGIN: origin,
});
const initial = createDatabaseFromSeed(
  dbPath,
  JSON.parse(
    readFileSync(join(workspace, 'server/core/database/application_schema.json'), 'utf8'),
  ) as ApplicationSchemaSeed,
  (tx) => {
    bootstrap_application(tx, Math.floor(Date.now() / 1000));
    if (macRoot) seed_original_mac_rows(tx);
  },
);
const vpsCredential = initial.write((tx) => issue_home_machine_credential(tx, 'linux')).credential;
const macCredential = macRoot
  ? issue_original_credential(initial, randomUUID()).credential
  : undefined;
if (macRoot)
  initial.write((tx) =>
    tx.run('UPDATE machine_executor_credentials SET platform=? WHERE machine_id=?', [
      'darwin',
      ORIGINAL_MAC_MACHINE_ID,
    ]),
  );
initial.close();

let context!: ConversationCompositionContext;
let registry!: HomeExecutorRegistry;
let core!: SqliteProcessConversationSystem;
let bound!: ReturnType<typeof compose_production_backends>;
let home: StartedServer | undefined;
let localLink: ExecutorLinkListener | null = null;
let cliEnvironment: NodeJS.ProcessEnv;
async function startHome() {
  let http!: HttpServer;
  home = await startServer({
    createExecutor(current) {
      registry = new HomeExecutorRegistry(current.database, current.clock, {
        db_path: dbPath,
        changes: current.changes,
        media_signal: current.media_signal,
        original_enabled: !!macRoot,
        application_revision: revision,
      });
      return registry;
    },
    readOpenRuns: (current) => current.executor!.open_runs(),
    createConversationCore(current) {
      context = current;
      const noLocalProvider = () => {
        throw new Error('The soak expects machine-owned Workers');
      };
      bound = compose_production_backends(
        current,
        {
          registry: registry_of_factories(for_every_built_in_backend(() => noLocalProvider)),
        },
        {
          drivers: [],
          http: () =>
            create_backend_runtime({
              database: current.database,
              config: current.config,
              now: () => current.clock.now(),
              one_shot_children: current.one_shot_children,
            }),
          stall_sources: () => [],
        },
      );
      core = create_production_conversation_core(current, bound);
      return core;
    },
    createBackendServices: () => bound.http,
    createEnvironments: create_test_environment_runtime,
    testAreas: [
      {
        prefix: '',
        routes: async (app) => {
          http = app.server;
        },
      },
    ],
  });
  localLink = await open_executor_link(http, socketPath);
  assert.ok(localLink);
  context.database.write((tx) => {
    tx.run(
      "INSERT OR IGNORE INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at) VALUES('private-chief','codex','/','full',0)",
    );
    tx.run(
      "INSERT INTO agents(agent_key,conversation_id) VALUES('chief_of_staff','private-chief') ON CONFLICT(agent_key) DO UPDATE SET conversation_id=excluded.conversation_id",
    );
  });
  target = home.address;
  cliEnvironment = {
    PLAN_ACTOR: 'chief',
    PLAN_LAUNCH_TOKEN: issue_launch_token(context.database, 'private-chief'),
    PLAN_SERVER_URL: home.address,
  };
}
async function stopHome() {
  target = null;
  localLink?.close();
  localLink = null;
  if (home) {
    await home.close({ deadline: performance.now() / 1000 + 25 });
    await home.shutdown_settled;
    home = undefined;
  }
}
async function cli(command: string, id: string, ...args: string[]) {
  const result = await run(['preview', command, '--ticket', id, ...args, '--json'], cliEnvironment);
  if (result.exit_code !== 0) throw new Error(command + ': ' + result.stderr);
  return JSON.parse(result.stdout);
}
async function waitFor<T>(
  work: () => T | Promise<T>,
  check: (value: T) => boolean,
  timeout = 25000,
) {
  const until = performance.now() + timeout;
  let latest: unknown;
  while (performance.now() < until) {
    try {
      const value = await work();
      if (check(value)) return value;
      latest = value;
    } catch (error) {
      latest = String(error);
    }
    await sleep(250);
  }
  throw new Error('Timed out waiting for fixture: ' + JSON.stringify(latest));
}
class Companion {
  readonly machine: (typeof machines)[number];
  readonly child: ChildProcess;
  private sequence = 0;
  private pending = new Map<number, (response: Record<string, any>) => void>();
  constructor(machine: (typeof machines)[number]) {
    this.machine = machine;
    const script = 'server/tests/preview_soak_machine.ts';
    if (machine.id === HOME_MACHINE_ID) {
      this.child = spawn(
        process.execPath,
        [
          script,
          join(tmpdir(), 'preview-repro', 'e' + process.pid),
          machine.id,
          socketPath,
          revision,
        ],
        { cwd: workspace, stdio: ['pipe', 'pipe', 'pipe'] },
      );
    } else {
      this.child = spawn(
        'ssh',
        [
          ...sshArgs,
          '-o',
          'ExitOnForwardFailure=yes',
          '-R',
          '127.0.0.1:' + tlsPort + ':127.0.0.1:' + tlsPort,
          sshHost!,
          'cd ' +
            macRoot +
            ' && PREVIEW_SOAK_CONTROL=' +
            (process.env.PREVIEW_SOAK_CONTROL === 'disarm' ? 'disarm' : 'none') +
            // The heavy slot shares Mac 1 fairly. caffeinate keeps it awake and ends with node.
            ' exec "$HOME/.local/bin/with-heavy-slot" caffeinate -i -s /opt/homebrew/bin/node ' +
            script +
            ' ' +
            macRoot +
            '/m' +
            process.pid +
            ' ' +
            machine.id +
            ' ' +
            origin +
            ' ' +
            revision,
        ],
        { stdio: ['pipe', 'pipe', 'pipe'] },
      );
    }
    createInterface({ input: this.child.stdout!, crlfDelay: Infinity }).on('line', (line) => {
      try {
        const response = JSON.parse(line);
        if (typeof response.request === 'number') this.pending.get(response.request)?.(response);
        else trace(response.event ?? 'companion-log', { machine: machine.name, ...response });
      } catch {
        trace('companion-output', { machine: machine.name, line });
      }
    });
    this.child.stderr!.on('data', (output: Buffer) =>
      trace('companion-error', { machine: machine.name, text: String(output) }),
    );
    this.child.stdin!.on('error', (error) =>
      trace('companion-input-error', { machine: machine.name, error: String(error) }),
    );
    this.child.once('exit', (code, signal) => {
      for (const resolve of this.pending.values())
        resolve({ error: 'Companion exited: ' + code + ' ' + signal });
    });
  }
  async call(action: string, parameters: object = {}): Promise<any> {
    const request = ++this.sequence;
    const response = new Promise<Record<string, any>>((resolve) =>
      this.pending.set(request, resolve),
    );
    try {
      this.child.stdin!.write(JSON.stringify({ request, action, ...parameters }) + '\n');
      const value = await Promise.race([
        response,
        sleep(30000, { error: 'Companion timed out: ' + action }, { ref: false }),
      ]);
      if ('error' in value) throw new Error(value.error);
      return value.result;
    } finally {
      this.pending.delete(request);
    }
  }
  async close() {
    if (this.child.exitCode !== null || this.child.signalCode !== null) return;
    const exited = once(this.child, 'close');
    try {
      await this.call('quit');
    } finally {
      this.child.stdin!.end();
    }
    const closed = await Promise.race([
      exited.then(() => true),
      sleep(15000, false, { ref: false }),
    ]);
    if (!closed) {
      this.child.kill('SIGTERM');
      await exited;
    }
  }
}
type Preview = {
  ticket: string;
  peer: Companion;
  case: string;
  appPort: number;
  appPid: number;
  generation: string;
  base_path: string;
  url: string;
  registeredAt: number;
  firstGood?: number;
  terminal?: { at: number; reason: string; status: number };
};
const peers: Companion[] = [];
const previews: Preview[] = [];
const failures: string[] = [];
const statusCounts: Record<string, Record<number, number>> = {};
function failure(caseName: string, error: unknown) {
  failures.push(caseName + ': ' + String(error));
  trace('case-failure', { case: caseName, error: String(error) });
}
function makeTicket(machine: string, title: string) {
  return context.database.write((tx) =>
    apply(tx, 'create', {
      title,
      principal: OWNER,
      now: context.clock.nowUnix(),
      title_max_chars: 200,
      worker_type: 'coding',
      machine_id: machine,
      employee_backend: 'codex',
      employee_launch_model: 'gpt-6.1-sol',
      employee_launch_reasoning_effort: null,
      model_source_is_historical: true,
    }),
  );
}
async function addWorker(peer: Companion, ordinal: number) {
  const ticket = makeTicket(peer.machine.id, 'Soak load ' + peer.machine.name + ' ' + ordinal);
  const worktree = await peer.call('worktree', { ticket: ticket.id });
  const conversation = 'preview_load_' + randomUUID().replaceAll('-', '');
  await core.start_conversation(
    new ConversationStartRequest({
      conversation_id: conversation,
      backend_key: parse_backend_instance_id('codex'),
      model: 'gpt-6.1-sol',
      reasoning_effort: null,
      role_materials: new ConversationRoleMaterials({
        role_text: 'Private scripted preview soak.',
        identity_environment_variables: [
          ['PLAN_ACTOR', 'worker'],
          ['PLAN_TICKET_ID', ticket.id],
        ],
      }),
      workspace_folder: worktree,
      workspace_path_policy: WorkspacePathPolicy.executor_default,
      access: 'full',
    }),
  );
  context.database.write((tx) =>
    apply(tx, 'conversation_started', ticket.id, {
      conversation_id: conversation,
      backend: 'codex',
      model: 'gpt-6.1-sol',
      reasoning_effort: null,
      now: context.clock.nowUnix(),
    }),
  );
  const outcome = await core.send(conversation, text_message_content('[CASE:interrupt-base]'), {
    sender_label: 'owner',
  });
  trace('worker-outcome', { machine: peer.machine.name, ticket: ticket.id, outcome });
}
async function createAppPreview(peer: Companion, caseName: string) {
  const ticket = makeTicket(peer.machine.id, 'Private preview ' + caseName).id;
  const prepared = await cli('prepare', ticket);
  const app = await peer.call('app-start', { ticket });
  const result = await cli('register', ticket, '--port', String(app.port));
  const preview: Preview = {
    ticket,
    peer,
    case: caseName,
    appPort: app.port,
    appPid: app.pid,
    generation: result.generation,
    base_path: result.base_path,
    url: result.url,
    registeredAt: performance.now(),
  };
  assert.equal(prepared.generation, result.generation);
  previews.push(preview);
  trace('registered', {
    ticket,
    machine: peer.machine.name,
    case: caseName,
    generation: preview.generation,
    url: preview.url,
    appPid: app.pid,
  });
  return preview;
}
const escrowedWs = new Set<WebSocket>();
async function sample(preview: Preview) {
  const machine = registry.get(preview.peer.machine.id)?.presence;
  let body = '';
  // Through the private TLS front door, as a browser reaches it. fetch() drops a custom Host.
  const raw = await new Promise<{ status: number }>((resolveReply, rejectReply) => {
    const outgoing = httpsRequest(
      origin + preview.base_path + '?client=soak',
      {
        ca: readFileSync(certificate),
        timeout: 2500,
      },
      (reply) => {
        const chunks: Buffer[] = [];
        reply.on('data', (chunk: Buffer) => chunks.push(chunk));
        reply.on('end', () => {
          body = Buffer.concat(chunks).toString('utf8').slice(0, replyLimit);
          resolveReply({ status: reply.statusCode! });
        });
        reply.on('error', rejectReply);
      },
    );
    outgoing.on('timeout', () => outgoing.destroy(new Error('Preview sample timed out')));
    outgoing.on('error', rejectReply);
    outgoing.end();
  });
  const state = await cli('show', preview.ticket);
  const record = (statusCounts[preview.generation] ??= {});
  record[raw.status] = (record[raw.status] ?? 0) + 1;
  if (raw.status === 200) preview.firstGood ??= performance.now();
  if (raw.status === 410 && preview.terminal === undefined) {
    preview.terminal = {
      at: performance.now(),
      reason: state.ended_reason ?? body,
      status: raw.status,
    };
    trace('preview-ended', {
      machine: preview.peer.machine.name,
      case: preview.case,
      generation: preview.generation,
      lifetimeMs: Math.round(preview.terminal.at - preview.registeredAt),
      reason: preview.terminal.reason,
      state: state.state ?? 'unknown',
      status: raw.status,
      machinePresent: machine?.is_present(),
      workerTurns: machine?.record()?.lease?.working_turns.length,
      local: await preview.peer.call('local-probe', { port: preview.appPort }).catch(String),
    });
  }
  trace('sample', {
    machine: preview.peer.machine.name,
    case: preview.case,
    generation: preview.generation,
    status: raw.status,
    state: state.state ?? 'unknown',
    reason: state.ended_reason,
    machinePresent: machine?.is_present(),
    workerTurns: machine?.record()?.lease?.working_turns.length,
  });
  return { status: raw.status, body, state };
}
function openBrowserSocket(preview: Preview) {
  assert.ok(target);
  const socket = new WebSocket(target.replace(/^http/, 'ws') + preview.base_path, {
    headers: { Host: new URL(origin).host, 'Tailscale-User-Login': login },
    handshakeTimeout: 2500,
  });
  escrowedWs.add(socket);
  socket.on('error', (error) =>
    trace('browser-websocket-error', {
      generation: preview.generation,
      error: String(error),
    }),
  );
  socket.once('close', (code, reason) => {
    escrowedWs.delete(socket);
    trace('browser-websocket-close', {
      generation: preview.generation,
      code,
      reason: reason.toString(),
    });
  });
  return socket;
}
async function echo(socket: WebSocket, preview: Preview) {
  const marker = 'soak-' + preview.generation;
  const message = once(socket, 'message', { signal: AbortSignal.timeout(2500) });
  socket.send(marker);
  assert.equal(String((await message)[0]), marker);
  trace('browser-echo', { generation: preview.generation });
}
async function stopPreview(preview: Preview) {
  if (!preview.terminal && home) {
    await cli('stop', preview.ticket);
    await sample(preview);
  }
  await preview.peer.call('app-stop', { ticket: preview.ticket });
}
async function scenario(name: string, work: () => Promise<void>) {
  try {
    await work();
    trace('case-finished', { case: name });
  } catch (error) {
    failure(name, error);
  }
}
async function freshForScenario(peer: Companion, caseName: string) {
  const group = await Promise.all(
    [0, 1, 2].map((index) => createAppPreview(peer, caseName + '-' + index)),
  );
  const later = group.at(-1)!;
  await waitFor(
    () => sample(later),
    (value) => value.status === 200,
    4000,
  );
  return later;
}

try {
  if (macRoot)
    execFileSync('ssh', [...sshArgs, sshHost!, 'umask 077; cat > ' + macRoot + '/preview-ca.pem'], {
      input: readFileSync(certificate),
    });
  await startHome();
  for (const machine of machines) {
    const peer = new Companion(machine);
    peers.push(peer);
    const runtime = await peer.call('init', {
      credential: machine.id === HOME_MACHINE_ID ? vpsCredential : macCredential,
    });
    await peer.call('executor-start');
    await waitFor(
      () => registry.get(machine.id)?.presence.supports_ticket_previews(),
      Boolean,
      45000,
    );
    trace('executor-ready', { machine: machine.name, runtime, origin });
  }
  await Promise.all(
    peers.flatMap((peer) =>
      Array.from({ length: loadWorkers }, (_, i) =>
        scenario('worker ' + peer.machine.name + ' ' + i, () => addWorker(peer, i)),
      ),
    ),
  );
  for (const peer of peers) {
    await scenario('worker presence ' + peer.machine.name, async () => {
      const turns = await waitFor(
        () => registry.get(peer.machine.id)?.presence.record()?.lease?.working_turns.length,
        (value) => (value ?? 0) >= loadWorkers,
        25000,
      );
      trace('worker-load-ready', { machine: peer.machine.name, turns });
    });
  }
  const steady = await Promise.all(
    peers.flatMap((peer) =>
      Array.from({ length: count }, (_, i) => createAppPreview(peer, 'steady-' + i)),
    ),
  );
  // Every steady sample must answer 200 and echo over a fresh browser WebSocket. The home
  // admits at most WEBSOCKET_GLOBAL (8) browser sockets, so at most 4 are open at once.
  const steadyMisses = new Map<Preview, number>();
  let echoSlots = 4;
  const echoWaiters: Array<() => void> = [];
  async function echoOnce(preview: Preview) {
    if (echoSlots === 0) await new Promise<void>((resolve) => echoWaiters.push(resolve));
    else echoSlots--;
    const socket = openBrowserSocket(preview);
    try {
      await once(socket, 'open', { signal: AbortSignal.timeout(2500) });
      await echo(socket, preview);
    } finally {
      if (socket.readyState !== WebSocket.CLOSED) {
        const closed = once(socket, 'close', { signal: AbortSignal.timeout(2500) }).catch(() =>
          socket.terminate(),
        );
        socket.close();
        await closed;
      }
      const next = echoWaiters.shift();
      if (next) next();
      else echoSlots++;
    }
  }
  const until = performance.now() + duration * 1000;
  while (performance.now() < until) {
    await Promise.all(
      steady.map(async (preview) => {
        if (preview.terminal) return;
        try {
          const { status } = await sample(preview);
          if (preview.terminal) return;
          assert.equal(status, 200, 'Steady preview sample');
          await echoOnce(preview);
        } catch (error) {
          steadyMisses.set(preview, (steadyMisses.get(preview) ?? 0) + 1);
          trace('steady-read-error', { generation: preview.generation, error: String(error) });
        }
      }),
    );
    if (steady.every((preview) => preview.terminal)) break;
    await sleep(2000);
  }
  for (const preview of steady) {
    if (preview.terminal)
      failure(preview.case + ' ' + preview.peer.machine.name, preview.terminal.reason);
    if (!preview.firstGood)
      failure(preview.case + ' ' + preview.peer.machine.name, 'No successful request');
    if (steadyMisses.has(preview))
      failure(
        preview.case + ' ' + preview.peer.machine.name,
        steadyMisses.get(preview) + ' samples without 200 and a WebSocket echo',
      );
    await stopPreview(preview);
  }
  await Promise.all(
    peers.map(async (peer) => {
      const label = peer.machine.name;
      await scenario('app restart ' + label, async () => {
        const preview = await freshForScenario(peer, 'app-restart');
        await peer.call('app-stop', { ticket: preview.ticket });
        await sleep(1800);
        const during = await sample(preview);
        const replacement = await peer.call('app-start', {
          ticket: preview.ticket,
          port: preview.appPort,
        });
        const recovered = await waitFor(
          () => sample(preview),
          (value) => value.status === 200 && value.body.includes('pid=' + replacement.pid),
          17000,
        );
        assert.equal(recovered.state.generation, preview.generation);
        trace('app-restart-recovered', {
          machine: label,
          generation: preview.generation,
          during: during.status,
          oldPid: preview.appPid,
          newPid: replacement.pid,
          after: recovered.status,
        });
        await stopPreview(preview);
      });
      await scenario('listener loss ' + label, async () => {
        const preview = await freshForScenario(peer, 'listener-loss');
        await peer.call('app-stop', { ticket: preview.ticket });
        const ended = await waitFor(
          () => sample(preview),
          (value) => value.status === 410,
          36000,
        );
        assert.match(ended.state.ended_reason, /The app stopped listening on port/);
      });
      if (peer.machine.id === ORIGINAL_MAC_MACHINE_ID)
        await scenario('relay-only disconnect ' + label, async () => {
          const preview = await freshForScenario(peer, 'relay-disconnect');
          const tunnel = relaySockets.get(preview.generation);
          assert.ok(tunnel);
          tunnel.destroy();
          const ended = await waitFor(
            () => sample(preview),
            (value) => value.status === 410,
          );
          const machinePresent = registry.get(peer.machine.id)?.presence.is_present();
          trace('relay-only-result', {
            machine: label,
            reason: ended.state.ended_reason,
            machinePresent,
          });
          // A dropped relay blames the machine only when the machine is really gone.
          assert.ok(ended.state.ended_reason);
          if (machinePresent)
            assert.notEqual(ended.state.ended_reason, 'The preview machine disconnected.');
        });
      await scenario('executor restart ' + label, async () => {
        const preview = await freshForScenario(peer, 'executor-restart');
        const previous = registry
          .get(peer.machine.id)
          ?.presence.current_identity()?.executor_incarnation;
        await peer.call('executor-stop');
        const ended = await waitFor(
          () => sample(preview),
          (value) => value.status === 410,
        );
        await peer.call('executor-start');
        await waitFor(
          () => registry.get(peer.machine.id)?.presence.current_identity()?.executor_incarnation,
          (value) => !!value && value !== previous,
          45000,
        );
        assert.equal(ended.state.ended_reason, 'The preview machine stopped.');
        const restored = await cli('prepare', preview.ticket);
        await cli('register', preview.ticket, '--port', String(preview.appPort));
        assert.notEqual(restored.generation, preview.generation);
        trace('executor-restart-result', {
          machine: label,
          reason: ended.state.ended_reason,
          previousGeneration: preview.generation,
          newGeneration: restored.generation,
        });
      });
    }),
  );
  await scenario('home restart', async () => {
    const registered = await Promise.all(
      peers.map((peer) => freshForScenario(peer, 'home-restart')),
    );
    await stopHome();
    await startHome();
    for (const preview of registered) {
      const expired = await sample(preview);
      assert.equal(expired.status, 410);
      assert.match(expired.body, /This preview address has expired\./);
      trace('home-restart-result', {
        machine: preview.peer.machine.name,
        oldStatus: expired.status,
        show: expired.state,
        oldBody: expired.body,
        local: await preview.peer.call('local-probe', { port: preview.appPort }),
      });
      const present = registry.get(preview.peer.machine.id)?.presence;
      await waitFor(() => present?.is_present(), Boolean, 45000);
      const prepared = await cli('prepare', preview.ticket);
      const next = await cli('register', preview.ticket, '--port', String(preview.appPort));
      assert.notEqual(prepared.generation, preview.generation);
      const reopened: Preview = {
        ...preview,
        ...next,
        case: 'home-restart-new-generation',
        registeredAt: performance.now(),
        terminal: undefined,
        firstGood: undefined,
      };
      assert.equal((await sample(reopened)).status, 200);
    }
  });
} finally {
  for (const socket of escrowedWs) socket.terminate();
  await Promise.allSettled(peers.map((peer) => peer.close()));
  await stopHome();
  proxy.closeAllConnections();
  for (const socket of relaySockets.values()) socket.destroy();
  await new Promise<void>((resolve) => proxy.close(() => resolve()));
  unregister();
  closeSync(dir);
  trace('summary', { failures, steadySeconds: duration, statusCounts });
}
if (requireSuccess && failures.length) process.exitCode = 1;
