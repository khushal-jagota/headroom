import { randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { FifoLock } from '../../../conversation/runtime/state.ts';
import { workspace_machine_marker } from '../../../files/logic/ticket_folder.ts';
import { RETENTION_SECONDS, type WorkspaceState } from '../../../ticket_workspaces/contracts.ts';
import { workspace_identity } from '../../../ticket_workspaces/filesystem.ts';
import { ExecutorPaths, SIMULATOR_RETRY_SECONDS } from '../configuration.ts';
import type { MachineRunningChild } from '../runner/contracts.ts';
import { MachineWorkspaceCleanup } from '../runner/workspaces.ts';
import { unexpected_workspaces } from '../testing/runner_fixture.ts';
import { SimulatorClones } from './clones.ts';
import { device_id } from './simctl.ts';

const ticket_id = 't_aaaaaaaa';
const ended = { ticket_id, done_at: 100, deleted: false };
const device = () => ({
  name: 'same',
  udid: randomUUID().toUpperCase(),
  state: 'Shutdown',
  isAvailable: true,
});

async function fixture() {
  const paths = new ExecutorPaths(await mkdtemp(join(tmpdir(), 'simulators-')));
  const folder = join(paths.ticket_folders, ticket_id);
  const workspace = workspace_identity(folder);
  const source = device(),
    clone = device();
  const devices = [source];
  const actions: string[][] = [];
  const keys = new Map<string, string>();
  const simctl = vi.fn(async (...args: string[]) => {
    if (args[0] === 'list') return JSON.stringify({ devices: { iOS: devices } });
    if (args[0] === 'clone') return clone.udid;
    actions.push(args);
    return '';
  });
  const lookup = vi.fn(async (_ticket: string, id: string) => ({
    simulator_public_key: keys.get(id),
    at_vps_ms: 100_000,
    states: [],
  }));
  const start = () => {
    const issuer = randomUUID();
    const store = new SimulatorClones(paths, simctl, issuer, lookup);
    keys.set(issuer, store.public_key);
    return store;
  };
  const store = start();
  const check_workspace = vi.fn(async () => true);
  const approve = vi.fn(async () => true);
  const lock = new FifoLock();
  const children: MachineRunningChild[] = [];
  const pass = async (state: WorkspaceState = ended, now = 101) => {
    const cleanup = new MachineWorkspaceCleanup({
      ...unexpected_workspaces,
      paths,
      workspace_home: paths.root,
      workspace_lock: lock,
      simulators: start(),
      cleanup_refused: () => false,
      check_workspace,
      retire_workspace: approve,
      native_children: { retained_children: () => children },
      sources: { count: () => 0, failed: () => false },
      commands: { records: () => [] },
      stop_and_publish: async ({ child, command_id }) => {
        children.splice(0, 1);
        actions.push(['stop', child.child_id]);
        return { child, command_id, disposition: 'succeeded', result: {} };
      },
    });
    await cleanup.cleanup([state], now);
  };
  const create = () => store.create(ticket_id, workspace, source.udid);
  return {
    paths,
    folder,
    workspace,
    source,
    clone,
    devices,
    actions,
    keys,
    lookup,
    simctl,
    store,
    approve,
    check_workspace,
    lock,
    children,
    pass,
    create,
  };
}

const setup = test.extend<{ mac: Awaited<ReturnType<typeof fixture>> }>({
  mac: async ({}, use) => {
    const mac = await fixture();
    try {
      await use(mac);
    } finally {
      await rm(mac.paths.root, { recursive: true, force: true });
    }
  },
});

// The local cleanup lock alone cannot see a remote start after the batch read.
// Reuse this runner and its temporary workspace without a simulator or server.
setup('a stale Done batch cannot remove the served copy during remote work', async ({ mac }) => {
  const { folder, pass, check_workspace } = mac;
  await rm(folder, { recursive: true });
  await mkdir(join(folder, 'artifacts'), { recursive: true });
  const evidence = join(folder, 'artifacts', 'proof.txt');
  await writeFile(evidence, 'proof');
  check_workspace.mockResolvedValueOnce(false);
  await pass(ended, ended.done_at + RETENTION_SECONDS);
  expect(await readFile(evidence, 'utf8')).toBe('proof');
  await pass(ended, ended.done_at + RETENTION_SECONDS);
  await expect(access(evidence)).rejects.toMatchObject({ code: 'ENOENT' });
});

setup('creation signs only a new UDID from simctl in the assigned workspace', async ({ mac }) => {
  const { store, workspace, source, clone, create, simctl, keys } = mac;
  for (const bad of ['booted', 'all', '', source.udid.slice(1), source.udid + 'x', null])
    expect(() => device_id(bad)).toThrow();
  await expect(
    store.create(ticket_id, { ...workspace, workspace_id: randomUUID() }, source.udid),
  ).rejects.toThrow('workspace changed');
  await expect(store.create(ticket_id, workspace, clone.udid)).rejects.toThrow('Unknown');
  expect(simctl.mock.calls.map((args) => args[0])).toEqual(['list']);
  clone.udid = source.udid;
  await expect(create()).rejects.toThrow('already existed');
  keys.clear();
  await expect(create()).rejects.toThrow('cannot verify');
  expect(await store.ticket_ids()).toEqual([]);
});

setup(
  'after folder removal only the verified clone on its original machine can retire',
  async ({ mac }) => {
    const { paths, folder, source, clone, devices, create, actions, keys, approve, pass } = mac;
    await create();
    devices.push(clone);
    await rm(folder, { recursive: true });
    const file = (id: string) => join(paths.root, 'simulator-clones', id + '.json');
    const original = JSON.parse(await readFile(file(clone.udid), 'utf8'));
    const forged = { ...original, record: { ...original.record, udid: source.udid } };
    await writeFile(file(source.udid), JSON.stringify(forged));
    await writeFile(
      file(clone.udid),
      JSON.stringify({ ...original, record: { ...original.record, created_at: 1 } }),
    );
    await pass();
    await writeFile(file(clone.udid), JSON.stringify(original));
    keys.set(original.record.issuer, 'foreign');
    await pass();
    keys.set(original.record.issuer, original.public_key);
    const marker = workspace_machine_marker(paths.ticket_folders);
    const saved = await readFile(marker);
    await writeFile(marker, randomUUID());
    await pass();
    expect(approve).not.toHaveBeenCalled();
    expect(actions).toEqual([]);
    await writeFile(marker, saved);
    await expect(access(folder)).rejects.toMatchObject({ code: 'ENOENT' });
    await pass();
    expect(actions).toEqual([['delete', clone.udid]]);
  },
);

setup(
  'deletion stops idle Workers, rechecks a booted clone on a later pass and reports expired retries',
  async ({ mac }) => {
    const {
      workspace,
      folder,
      clone,
      devices,
      create,
      actions,
      store,
      children,
      approve,
      pass,
      lock,
    } = mac;
    const unavailable = device();
    const absent = device();
    const target = { ...clone };
    for (const d of [target, unavailable, absent]) {
      clone.udid = d.udid;
      await create();
    }
    unavailable.isAvailable = false;
    devices.push(target, unavailable);
    await rm(folder, { recursive: true });
    const deleted = { ticket_id, done_at: null, deleted: true };
    const worker = {
      owner: { kind: 'ticket', id: ticket_id },
      reference: { child_id: 'worker' },
      workspace,
      active_turn: null,
      open_tool_calls: new Set(['active']),
      background_task_ids: new Set(),
    } as unknown as MachineRunningChild;
    children.push(worker);
    await pass(deleted);
    expect(approve).not.toHaveBeenCalled();
    worker.open_tool_calls.clear();
    let between = false;
    let next_saw_waiter = false;
    approve
      .mockImplementationOnce(async () => {
        void lock.run(() => {
          between = true;
        });
        return true;
      })
      .mockImplementationOnce(async () => {
        target.state = 'Booted';
        return true;
      })
      .mockImplementationOnce(async () => {
        next_saw_waiter = between;
        return true;
      });
    await pass(deleted);
    expect(next_saw_waiter).toBe(true);
    expect(actions).toEqual([
      ['stop', 'worker'],
      ['shutdown', target.udid],
    ]);
    expect(await store.ticket_ids()).toHaveLength(2);
    target.state = 'Shutdown';
    await pass({ ...ended, done_at: null });
    approve.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    await pass(deleted);
    expect(actions).toHaveLength(2);
    // A Mac can reconnect after the normal seven-day folder cleanup.
    await pass(deleted, 100 + 8 * 24 * 60 * 60);
    expect(actions.slice(2)).toEqual([['delete', target.udid]]);
    expect(await store.ticket_ids()).toEqual([ticket_id]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      // Loss of the issuer key must not keep an expired record alive.
      const savedKeys = new Map(mac.keys);
      mac.keys.clear();
      mac.lookup.mockClear();
      await pass(deleted, 100 + SIMULATOR_RETRY_SECONDS);
      expect(mac.lookup).not.toHaveBeenCalled();
      const report = JSON.parse(
        await readFile(join(mac.paths.root, 'ticket-workspaces-cleanup.json'), 'utf8'),
      );
      expect(report.expired_simulator_records).toEqual([{ ticket_id, udid: unavailable.udid }]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(unavailable.udid));
      const path = join(mac.paths.root, 'simulator-clones', unavailable.udid + '.json');
      await rename(path + '.expired', path);
      // Replaying the file with a missing machine marker must still expire it.
      for (const [id, key] of savedKeys) mac.keys.set(id, key);
      await rm(workspace_machine_marker(mac.paths.ticket_folders));
      unavailable.isAvailable = true;
      await pass(deleted, 101 + SIMULATOR_RETRY_SECONDS);
      expect(mac.lookup).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
    expect(actions).toHaveLength(3);
    expect(await store.ticket_ids()).toEqual([]);
  },
);
