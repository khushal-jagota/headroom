/** Private preview soak companion. Run from a rehearsal copy on VPS 1 or Mac 1. */
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { write_credential, credential_path } from '../executor/credential_file.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import { launch_server_folders } from '../executor/machine/server_folders.ts';
import { ExecutorPaths } from '../executor/machine/configuration.ts';

const workspace = realpathSync(new URL('../../', import.meta.url));
const root = resolve(process.argv[2]!);
const id = process.argv[3]!;
const origin = process.argv[4]!;
const revision = process.argv[5]!;
assert.match(revision, /^[a-f0-9]{40}$/);
assert.ok(root.includes('preview-repro') || root.includes('preview-soak.'));
assert.ok(origin.includes('preview-repro') || origin.startsWith('https://127.0.0.1:'));
const trace = (value: object) => process.stdout.write(JSON.stringify(value) + '\n');
mkdirSync(root, { mode: 0o700, recursive: true });
const bins = join(root, 'bin');
mkdirSync(bins, { recursive: true });
for (const provider of ['.codex', '.claude'])
  mkdirSync(join(root, 'home', provider), { mode: 0o700, recursive: true });
const node = process.execPath;
const provider = join(workspace, 'server/drivers/codex/testing/scripted_app_server.ts');
writeFileSync(
  join(bins, 'codex'),
  '#!/bin/sh\nexport UNIT17_CORE_PROOF=1\nexport UNIT17_TRACE=' +
    JSON.stringify(join(root, 'provider-trace.jsonl')) +
    '\nexec ' +
    JSON.stringify(node) +
    ' ' +
    JSON.stringify(provider) +
    ' "$@"\n',
  { mode: 0o700 },
);
const folders = launch_server_folders(root, id, origin);
const paths = new ExecutorPaths(root, folders);
const executorEnvironment = {
  // A private home keeps the private executor away from the real agent skill homes.
  HOME: join(root, 'home'),
  PATH: bins + ':' + dirname(node) + ':/usr/bin:/bin',
  NODE_EXTRA_CA_CERTS: id === HOME_MACHINE_ID ? undefined : join(workspace, 'preview-ca.pem'),
  PLAN_APP_ROOT: workspace,
  PLAN_APP_SHA: revision,
  PLAN_EXECUTOR_ROOT: root,
  PLAN_EXECUTOR_RUNTIME_CHILD: '1',
  PLAN_EXECUTOR_WORKER_LAUNCHER: node,
  PREVIEW_TRACE: '1',
  PREVIEW_SOAK_CONTROL: process.env.PREVIEW_SOAK_CONTROL,
};

let executor: ChildProcess | undefined;
const applications = new Map<string, ChildProcess>();
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
async function stop(child: ChildProcess | undefined, signal: NodeJS.Signals = 'SIGTERM') {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exit = once(child, 'close');
  child.kill(signal);
  const closed = await Promise.race([exit.then(() => true), sleep(15000, false, { ref: false })]);
  if (closed) return;
  child.kill('SIGKILL');
  await exit;
}
async function cleanup() {
  await Promise.all([...applications.values()].map((child) => stop(child)));
  await stop(executor);
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    input.close();
    void cleanup();
  });
}
try {
  for await (const line of input) {
    const command = JSON.parse(line);
    try {
      let result: unknown = null;
      if (command.action === 'init') {
        await write_credential(credential_path(root), command.credential);
        result = { platform: process.platform, arch: process.arch, node: process.version };
      } else if (command.action === 'executor-start') {
        assert.ok(!executor || executor.exitCode !== null || executor.signalCode !== null);
        executor = spawn(
          node,
          [join(workspace, 'server/tests/preview_soak_executor.ts'), id, origin, revision],
          {
            cwd: workspace,
            env: executorEnvironment,
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        );
        for (const [stream, pipe] of [
          ['stdout', executor.stdout!],
          ['stderr', executor.stderr!],
        ] as const) {
          createInterface({ input: pipe, crlfDelay: Infinity }).on('line', (text: string) => {
            trace({ event: 'executor-log', stream, text });
          });
        }
        executor.once('exit', (code, signal) => trace({ event: 'executor-exit', code, signal }));
        result = executor.pid;
      } else if (command.action === 'executor-stop') {
        await stop(executor, command.force ? 'SIGKILL' : 'SIGTERM');
      } else if (command.action === 'app-start') {
        assert.match(command.ticket, /^t_[a-z0-9]+$/);
        const worktree = join(paths.ticket_folders, command.ticket, 'worktree');
        mkdirSync(worktree, { recursive: true });
        const child = spawn(
          node,
          [join(workspace, 'server/tests/preview_soak_app.ts'), String(command.port ?? 0)],
          {
            cwd: worktree,
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        );
        applications.set(command.ticket, child);
        child.stderr!.on('data', (text: Buffer) =>
          trace({ event: 'app-error', text: String(text) }),
        );
        const [port] = await Promise.race([
          once(child.stdout!, 'data'),
          once(child, 'close').then(() => {
            throw new Error('Preview app failed to start');
          }),
        ]);
        result = { port: Number(String(port).trim()), pid: child.pid };
      } else if (command.action === 'worktree') {
        assert.match(command.ticket, /^t_[a-z0-9]+$/);
        const worktree = join(paths.ticket_folders, command.ticket, 'worktree');
        mkdirSync(worktree, { recursive: true });
        result = worktree;
      } else if (command.action === 'app-stop') {
        await stop(applications.get(command.ticket));
        applications.delete(command.ticket);
      } else if (command.action === 'local-probe') {
        const response = await fetch('http://127.0.0.1:' + command.port + '/', {
          signal: AbortSignal.timeout(2000),
        });
        result = { status: response.status, text: await response.text() };
      } else if (command.action === 'quit') {
        await cleanup();
        trace({ request: command.request, result });
        break;
      } else throw new Error('Unknown soak command');
      trace({ request: command.request, result });
    } catch (error) {
      trace({ request: command.request, error: String(error) });
    }
  }
} finally {
  await cleanup();
}
