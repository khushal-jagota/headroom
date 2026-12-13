/** A real scripted process group proves cleanup that recording commands cannot show. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { BackendCommands } from '../conversation/snapshot/commands.ts';
import { OneShotChildren } from '../lifecycle/one_shot_children.ts';
import { ensure_cli_compatible } from '../conversation/backends/cli_compatibility.ts';
import { create_vps_status_dependencies } from '../environments/vps_status/probes.ts';

interface OwnedProcesses {
  parent: number;
  descendant: number;
}
const pause = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
async function within<T>(operation: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error('Scripted command did not settle in time')),
          milliseconds,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
function stopped(pid: number): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // Zombies and the transient dead states cannot retain pipes or execute.
    const state = stat.slice(stat.lastIndexOf(')') + 2, stat.lastIndexOf(')') + 3);
    return ['Z', 'X', 'x'].includes(state);
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      ['ENOENT', 'ESRCH'].includes(String(error.code))
    )
      return true;
    throw error;
  }
}
async function process_ids(path: string): Promise<OwnedProcesses> {
  const deadline = performance.now() + 3000;
  while (performance.now() < deadline) {
    try {
      return JSON.parse(readFileSync(path, 'utf8')) as OwnedProcesses;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    await pause(10);
  }
  throw new Error('Scripted child did not report its owned process IDs');
}
async function group_stopped(owned: OwnedProcesses): Promise<void> {
  const deadline = performance.now() + 2000;
  let parent_stopped = stopped(owned.parent);
  let descendant_stopped = stopped(owned.descendant);
  while ((!parent_stopped || !descendant_stopped) && performance.now() < deadline) {
    await pause(10);
    if (!parent_stopped) parent_stopped = stopped(owned.parent);
    if (!descendant_stopped) descendant_stopped = stopped(owned.descendant);
  }
  // Keep the terminal sample instead of reopening /proc during its removal.
  expect(parent_stopped).toBe(true);
  expect(descendant_stopped).toBe(true);
}

// Distinct risk: a child can hold pipes through a grandchild after its own exit.
// Reuse Node itself, without a listener, provider CLI, database, or another test host.
test.skipIf(process.platform !== 'linux')(
  'commands join cancellation and shutdown, and close inherited pipes after normal parent exit',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'panels-backend-commands-'));
    const script = join(root, 'scripted-command.cjs');
    const probe = join(root, 'scripted-probe');
    const bin = join(root, 'bin');
    mkdirSync(bin);
    const probe_source =
      `#!${process.execPath}\n` +
      [
        "const fs=require('node:fs');",
        'const marker=process.env.P21_PROBE_MARKER;',
        "fs.writeFileSync(marker+'.tmp',JSON.stringify({parent:process.pid,descendant:process.pid}));",
        "fs.renameSync(marker+'.tmp',marker);",
        "process.stdout.write('2.1.326 (Claude Code)\\n');setInterval(()=>{},1000);",
      ].join('\n');
    writeFileSync(probe, probe_source, { mode: 0o700 });
    writeFileSync(join(bin, 'ps'), probe_source, { mode: 0o700 });
    const prior = { PATH: process.env.PATH, P21_PROBE_MARKER: process.env.P21_PROBE_MARKER };
    writeFileSync(
      script,
      [
        "const {spawn} = require('node:child_process');",
        "const {writeFileSync, renameSync} = require('node:fs');",
        "const descendant = spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 500)'], {stdio: ['ignore', 'inherit', 'inherit']});",
        "descendant.once('spawn', () => {",
        "  writeFileSync(process.argv[2] + '.tmp', JSON.stringify({parent: process.pid, descendant: descendant.pid}));",
        "  renameSync(process.argv[2] + '.tmp', process.argv[2]);",
        "  if (process.argv[3] === 'exit') process.exit(0);",
        '  setInterval(() => {}, 1000);',
        '});',
      ].join('\n'),
    );
    const owned_groups: OwnedProcesses[] = [];
    const owners: BackendCommands[] = [];
    const signals = vi.spyOn(process, 'kill');
    try {
      for (const mode of ['abort', 'shutdown', 'exit'] as const) {
        const children = new OneShotChildren();
        const commands = new BackendCommands(children);
        owners.push(commands);
        const controller = new AbortController();
        const marker = join(root, `${mode}.json`);
        const first_signal = signals.mock.calls.length;
        // Observe rejection immediately: request abort and shutdown intentionally reject.
        const operation = commands
          .run([process.execPath, script, marker, mode], {
            timeout_seconds: 10,
            signal: controller.signal,
          })
          .then(
            (value) => ({ value }),
            (error: unknown) => ({ error }),
          );
        const owned = await process_ids(marker);
        owned_groups.push(owned);
        if (mode === 'abort') {
          const reason = new Error('Scripted request abort');
          controller.abort(reason);
          expect(await within(operation, 2000)).toEqual({ error: reason });
        } else if (mode === 'shutdown') {
          // All three adapters share the SAME actual-close owner. `ps` resolves
          // only to our private Node script, never a host metrics command.
          const version_marker = join(root, 'version.json');
          const status_marker = join(root, 'status.json');
          process.env.PATH = bin + ':' + prior.PATH;
          process.env.P21_PROBE_MARKER = status_marker;
          const version = ensure_cli_compatible('claude', probe, {
            children,
            environment: { P21_PROBE_MARKER: version_marker },
          }).then(
            () => null,
            (error: unknown) => error,
          );
          const status = create_vps_status_dependencies(children)
            .process_lines()
            .then(
              () => null,
              (error: unknown) => error,
            );
          owned_groups.push(await process_ids(version_marker), await process_ids(status_marker));
          await within(commands.shutdown(), 2000);
          expect(await version).toBeInstanceOf(Error);
          expect(await status).toBeInstanceOf(Error);
          await children.settled();
          const settled = await operation;
          expect('error' in settled && settled.error).toBeInstanceOf(Error);
          if ('error' in settled)
            expect((settled.error as Error).message).toBe('Backend commands stopped at shutdown');
        } else {
          // The ten-second command timer must not be needed to release the held pipes.
          const settled = await within(operation, 2000);
          expect('value' in settled && settled.value.exit_code).toBe(0);
          // This mode never requests a stop. Exit cleanup must not signal the
          // retired leader's PGID, even though the finite descendant holds pipes.
          expect(signals.mock.calls.slice(first_signal)).toEqual([]);
        }
        // run/shutdown settled only after the owned parent exited.
        expect(stopped(owned.parent)).toBe(true);
        await group_stopped(owned);
      }
    } finally {
      // Owners can stop live leaders. Finite descendants exit themselves after
      // parent exit, so cleanup never signals a retired or reused numeric group.
      await within(Promise.allSettled(owners.map((owner) => owner.shutdown())), 3000);
      for (const owned of owned_groups) await group_stopped(owned);
      signals.mockRestore();
      for (const [name, value] of Object.entries(prior)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      rmSync(root, { recursive: true, force: true });
    }
  },
  15_000,
);

// Exit can precede delivery of bytes already in a native command's pipes.
// A controlled child reproduces that boundary deterministically without another process host.
test('commands retain bytes delivered after exit and settle only after pipe close', async () => {
  const { EventEmitter } = await import('node:events');
  const { PassThrough } = await import('node:stream');
  const child = Object.assign(new EventEmitter(), {
    pid: 12345,
    exitCode: null as number | null,
    signalCode: null,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
  });
  const children = {
    spawn: vi.fn(() => child),
  } as unknown as import('../lifecycle/contracts.ts').OwnedOneShotChildren;
  const commands = new BackendCommands(children);
  const pending = commands.run(['sysctl-fixture'], { timeout_seconds: 2 });
  child.exitCode = 0;
  child.emit('exit', 0, null);
  await new Promise<void>((resolve) => setImmediate(resolve));
  child.stdout.end('01234567-89ab-cdef-0123-456789abcdef\n');
  child.stderr.end('diagnostic\n');
  await new Promise<void>((resolve) => setImmediate(resolve));
  child.emit('close', 0, null);
  expect(await pending).toEqual({
    exit_code: 0,
    standard_output: '01234567-89ab-cdef-0123-456789abcdef\n',
    standard_error: 'diagnostic\n',
  });
});

test('deadline and abort close inherited pipes before or after leader exit without late signals', async () => {
  const { EventEmitter } = await import('node:events');
  const { PassThrough } = await import('node:stream');
  const signal = vi.spyOn(process, 'kill').mockImplementation(() => true);
  try {
    for (const mode of ['timeout', 'abort', 'timeout-before-exit', 'abort-before-exit'] as const) {
      const child = Object.assign(new EventEmitter(), {
        pid: 12345,
        exitCode: null as number | null,
        signalCode: null,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
      });
      let closed = 0;
      for (const stream of [child.stdout, child.stderr])
        stream.once('close', () => {
          if (++closed === 2) child.emit('close', 0, null);
        });
      const children = {
        spawn: vi.fn(() => child),
      } as unknown as import('../lifecycle/contracts.ts').OwnedOneShotChildren;
      const commands = new BackendCommands(children);
      const controller = new AbortController();
      const pending = commands.run(['inherited-pipe-fixture'], {
        timeout_seconds: mode.startsWith('timeout') ? 0.01 : 2,
        signal: controller.signal,
      });
      const settled = pending.then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      const first_signal = signal.mock.calls.length;
      if (mode.endsWith('before-exit')) {
        if (mode.startsWith('abort')) controller.abort(new Error('stop exited command'));
        // The deadline fires on its own timer; wait for its signal to the process group.
        else
          await vi.waitFor(() => expect(signal.mock.calls.length - first_signal).toBe(1), {
            interval: 1,
          });
      }
      child.exitCode = 0;
      child.emit('exit', 0, null);
      if (mode === 'abort') controller.abort(new Error('stop exited command'));
      expect(signal.mock.calls.length - first_signal).toBe(mode.endsWith('before-exit') ? 1 : 0);
      const outcome = await settled;
      if ('value' in outcome) {
        expect(outcome.value.exit_code).toBe(-1);
        expect(outcome.value.standard_error).toContain('did not answer within');
      } else expect((outcome.error as Error).message).toBe('stop exited command');
      expect(child.stdout.destroyed).toBe(true);
      expect(child.stderr.destroyed).toBe(true);
    }
  } finally {
    signal.mockRestore();
  }
});
