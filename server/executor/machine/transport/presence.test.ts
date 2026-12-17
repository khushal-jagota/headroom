/** The cleanup pass asks the home about Ticket folders only when the answer can matter. */
import { randomUUID } from 'node:crypto';
import { FifoLock } from '../../../conversation/runtime/state.ts';
import { workspace_identity } from '../../../ticket_workspaces/filesystem.ts';
import { OWNERSHIP_FILE, type WorkspaceState } from '../../../ticket_workspaces/contracts.ts';
import { ExecutorPaths } from '../configuration.ts';
import { MachineWorkspaceCleanup } from '../runner/workspaces.ts';
import { SimulatorClones } from '../simulators/clones.ts';
import { unexpected_workspaces } from '../testing/runner_fixture.ts';
import { afterEach, expect, test, vi } from 'vitest';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MachineLeaseLoop, type MachineLeaseOptions } from './presence.ts';

afterEach(() => {
  vi.useRealTimers();
});

test('cleanup refreshes Ticket states for actionable folders and for clones that outlive them', async () => {
  vi.useFakeTimers({ toFake: ['performance'] });
  const paths = new ExecutorPaths(await mkdtemp(join(tmpdir(), 'presence-')));
  const root = paths.ticket_folders;
  try {
    // Only logs: cleanup keeps it whatever its state, so the home is not asked.
    await mkdir(join(root, 't_aaaaaaaa/logs'), { recursive: true });
    // Empty, and logs beside another file: cleanup can still act, so both are asked.
    await mkdir(join(root, 't_bbbbbbbb'));
    await mkdir(join(root, 't_cccccccc/logs'), { recursive: true });
    await writeFile(join(root, 't_cccccccc/notes.md'), 'kept');
    // A folder that cannot be read stays listed, so cleanup still decides about it.
    await mkdir(join(root, 't_dddddddd'));
    await chmod(join(root, 't_dddddddd'), 0o000);
    const asked: string[][] = [];
    const cleaned: number[] = [];
    const options = {
      client: {
        async workspace_states(ids: readonly string[]) {
          asked.push([...ids]);
          return { states: [], at_vps_ms: 1_700_000_000_000 };
        },
      },
      workspace_root: root,
      runner: {
        async refresh_worker_cleanup() {},
        async cleanup_workspaces(_states: unknown, now: number) {
          cleaned.push(now);
        },
      },
      warn: (message: string) => {
        throw new Error(message);
      },
    } as unknown as MachineLeaseOptions;
    const loop = new MachineLeaseLoop(options);
    const pass = () => loop['cleanup_workspaces']();
    await pass();
    expect(asked).toEqual([['t_bbbbbbbb', 't_cccccccc', 't_dddddddd']]);
    expect(cleaned).toHaveLength(1);
    // The same list within a minute uses the last answer.
    vi.advanceTimersByTime(59_000);
    await pass();
    expect(asked).toHaveLength(1);
    // A changed list asks at once.
    await writeFile(join(root, 't_aaaaaaaa/notes.md'), 'new');
    await pass();
    expect(asked.at(-1)).toEqual(['t_aaaaaaaa', 't_bbbbbbbb', 't_cccccccc', 't_dddddddd']);
    expect(cleaned).toHaveLength(2);
    // After a minute the same list asks again; cleanup itself still waits for its own gate.
    vi.advanceTimersByTime(60_000);
    await pass();
    expect(asked).toHaveLength(3);
    expect(cleaned).toHaveLength(2);
    // When cleanup is due, it reads fresh states first, never a kept answer.
    vi.advanceTimersByTime(530_000);
    await pass();
    expect(asked).toHaveLength(4);
    expect(cleaned).toHaveLength(2);
    vi.advanceTimersByTime(20_000);
    await pass();
    expect(asked).toHaveLength(5);
    expect(cleaned).toHaveLength(3);
    // When every folder holds only logs, there is nothing to ask: cleanup runs on the local clock.
    for (const name of ['t_bbbbbbbb', 't_cccccccc', 't_dddddddd'])
      await chmod(join(root, name), 0o700).then(() =>
        rm(join(root, name), { recursive: true, force: true }),
      );
    await rm(join(root, 't_aaaaaaaa/notes.md'));
    const before_empty = Math.floor(Date.now() / 1000);
    await pass();
    expect(asked).toHaveLength(5);
    expect(cleaned).toHaveLength(4);
    expect(cleaned.at(-1)).toBeGreaterThanOrEqual(before_empty);

    // A deferred clone makes the same logs-only Ticket actionable again.
    await check_clone_retries(paths, options, asked);
  } finally {
    await chmod(join(root, 't_dddddddd'), 0o700).catch(() => {});
    await rm(paths.root, { recursive: true, force: true });
  }
});

// A stale lease, a same-name device or an expired folder must never authorize removal.
async function check_clone_retries(
  paths: ExecutorPaths,
  options: MachineLeaseOptions,
  asked: string[][],
) {
  const ticket_id = 't_aaaaaaaa';
  const folder = join(paths.ticket_folders, ticket_id);
  const identity = workspace_identity(folder);
  const source = {
    name: 'same',
    udid: randomUUID().toUpperCase(),
    state: 'Booted',
    isAvailable: true,
  };
  const clone = { ...source, udid: randomUUID().toUpperCase() };
  const actions: string[][] = [];
  let fail_delete = true;
  let devices = [source];
  const store = () =>
    new SimulatorClones(paths, async (...args) => {
      if (args[0] === 'list') return JSON.stringify({ devices: { iOS: devices } });
      if (args[0] === 'clone') return clone.udid;
      actions.push(args);
      if (args[0] === 'delete' && fail_delete) throw new Error('device busy');
      return '';
    });
  const first = store();
  await first.create(ticket_id, identity, source.udid);
  await rm(join(folder, OWNERSHIP_FILE));
  let state: WorkspaceState = { ticket_id, ended_at: 123, deleted: false };
  let busy = false;
  let offline = false;
  const approve = vi.fn(async () => true);
  const restart = () => {
    const simulators = store();
    const cleanup = new MachineWorkspaceCleanup({
      ...unexpected_workspaces,
      paths,
      workspace_home: paths.root,
      simulators,
      workspace_lock: new FifoLock(),
      cleanup_refused: () => busy,
      retire_workspace: approve,
      native_children: { retained_children: () => [] },
      sources: { count: () => 0, failed: () => false },
      commands: { records: () => [] },
      stop_and_publish: async () => {
        throw new Error('No live child');
      },
    });
    const loop = new MachineLeaseLoop({
      ...options,
      warn(message) {
        if (!offline) throw new Error(message);
      },
      simulators,
      client: {
        ...options.client,
        async workspace_states(ids) {
          if (offline) throw new Error('home unreachable');
          asked.push([...ids]);
          return { states: ids.includes(ticket_id) ? [state] : [], at_vps_ms: 1_700_000_000_000 };
        },
      },
      runner: { ...options.runner, cleanup_workspaces: cleanup.cleanup.bind(cleanup) },
    });
    return async () => {
      vi.advanceTimersByTime(601_000);
      await loop['cleanup_workspaces']();
    };
  };
  let pass = restart();
  devices = [source, { ...clone, isAvailable: false }];
  await pass();
  expect(asked.at(-1)).toEqual([ticket_id]);
  await rm(folder, { recursive: true });
  devices = [source, clone, clone];
  await pass();
  expect(actions).toEqual([]);
  devices = [source, clone];
  offline = true;
  await pass();
  offline = false;
  approve.mockResolvedValueOnce(false);
  await pass();
  expect(approve).toHaveBeenCalledWith(state, identity);
  expect(actions).toEqual([]);
  await pass();
  expect(actions).toEqual([['shutdown', clone.udid]]);
  pass = restart();
  clone.state = 'Shutdown';
  state = { ...state, ended_at: null };
  await pass();
  state = { ...state, ended_at: 456 };
  approve.mockImplementationOnce(async () => {
    busy = true;
    return true;
  });
  await pass();
  expect(actions).toHaveLength(1);
  busy = false;
  // A device can boot while the home decides. The stale Shutdown observation cannot authorize deletion.
  approve.mockImplementationOnce(async () => {
    clone.state = 'Booted';
    return true;
  });
  await pass();
  expect(actions.at(-1)).toEqual(['shutdown', clone.udid]);
  clone.state = 'Shutdown';
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    await pass();
    expect(warning).toHaveBeenCalledOnce();
  } finally {
    warning.mockRestore();
  }
  fail_delete = false;
  expect(await first.ticket_ids()).toEqual([ticket_id]);
  await pass();
  expect(actions).toEqual([
    ['shutdown', clone.udid],
    ['shutdown', clone.udid],
    ['delete', clone.udid],
    ['delete', clone.udid],
  ]);
  expect(await first.ticket_ids()).toEqual([]);

  // The device vanished outside Panels. A fresh complete list settles the record without a command.
  devices = [source];
  await first.create(ticket_id, workspace_identity(folder), source.udid);
  await rm(folder, { recursive: true });
  await pass();
  expect(actions).toHaveLength(4);
  expect(await first.ticket_ids()).toEqual([]);
}
