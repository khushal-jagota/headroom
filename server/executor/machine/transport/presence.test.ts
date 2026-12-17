/** The cleanup pass asks the home about Ticket folders only when the answer can matter. */
import { afterEach, expect, test, vi } from 'vitest';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MachineLeaseLoop, type MachineLeaseOptions } from './presence.ts';

afterEach(() => {
  vi.useRealTimers();
});

test('cleanup skips logs-only folders and rereads states once a minute or when the list changes', async () => {
  vi.useFakeTimers({ toFake: ['performance'] });
  const root = await mkdtemp(join(tmpdir(), 'presence-'));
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
    const clone_owners: string[] = [];
    let offline = false;
    const options = {
      simulators: { ticket_ids: async () => clone_owners },
      client: {
        async workspace_states(ids: readonly string[]) {
          asked.push([...ids]);
          if (offline) throw new Error('Home unreachable');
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
        if (!offline) throw new Error(message);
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

    // Clone records outlive the folder. Ask for the logs-only and absent owners again on reconnect.
    clone_owners.push('t_aaaaaaaa', 't_bbbbbbbb');
    offline = true;
    await pass();
    expect(cleaned).toHaveLength(4);
    offline = false;
    await pass();
    expect(asked.at(-1)).toEqual(clone_owners);
    expect(cleaned).toHaveLength(5);
  } finally {
    await chmod(join(root, 't_dddddddd'), 0o700).catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});
