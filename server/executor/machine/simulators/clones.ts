import { readFileSync } from 'node:fs';
import { mkdir, readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ticket_folder } from '../../../files/logic/ticket_folder.ts';
import {
  TICKET_ID_PATTERN,
  type WorkspaceIdentity,
  type WorkspaceState,
} from '../../../ticket_workspaces/contracts.ts';
import { read_workspace_identity } from '../../../ticket_workspaces/filesystem.ts';
import {
  entry_stat,
  read_workspace_machine,
  stat_sync,
  uuid,
} from '../../../ticket_workspaces/filesystem/shared.ts';
import type { ExecutorPaths } from '../configuration.ts';
import { simulator_action } from './logic/retirement.ts';
import type { Simctl, SimulatorClone, SimulatorCleanup } from './contracts.ts';
import { device_id, inventory } from './simctl.ts';

const ticket_pattern = new RegExp(`^${TICKET_ID_PATTERN}$`);

// A receipt belongs to the executor, independently of the checkout and artifact deadlines.
export class SimulatorClones {
  private readonly root: string;
  private readonly tickets: string;
  private readonly simctl: Simctl;
  constructor(paths: ExecutorPaths, simctl: Simctl) {
    this.root = join(paths.root, 'simulator-clones');
    this.tickets = paths.ticket_folders;
    this.simctl = simctl;
  }

  async create(ticket_id: string, workspace: WorkspaceIdentity, source: unknown): Promise<string> {
    if (!ticket_pattern.test(ticket_id)) throw new Error('Invalid Ticket');
    const actual = read_workspace_identity(ticket_folder(this.tickets, ticket_id), ticket_id);
    if (
      actual.machine_id !== workspace.machine_id ||
      actual.workspace_id !== workspace.workspace_id
    )
      throw new Error('Ticket workspace changed');
    const original = device_id(source);
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    if (!(await entry_stat(this.root))?.isDirectory())
      throw new Error('Invalid simulator directory');
    const before = await inventory(this.simctl);
    if (!before.some((device) => device.udid === original))
      throw new Error('Unknown source simulator');
    const udid = device_id(await this.simctl('clone', original, 'Panels ' + ticket_id));
    if (before.some((device) => device.udid === udid)) throw new Error('Simulator already existed');
    const record: SimulatorClone = { ...actual, ticket_id, udid };
    try {
      await writeFile(join(this.root, udid + '.json'), JSON.stringify(record), {
        flag: 'wx',
        mode: 0o600,
        flush: true,
      });
    } catch (cause) {
      throw new Error(
        `Created simulator ${udid} but could not confirm its ownership record. Report this UDID to the Chief.`,
        { cause },
      );
    }
    return udid;
  }

  private read_record(name: string): SimulatorClone | null {
    const path = join(this.root, name);
    if (!stat_sync(this.root)?.isDirectory() || !stat_sync(path)?.isFile()) return null;
    const record = JSON.parse(readFileSync(path, 'utf8'));
    const udid = device_id(record.udid);
    if (
      name !== udid + '.json' ||
      typeof record.ticket_id !== 'string' ||
      !ticket_pattern.test(record.ticket_id)
    )
      return null;
    return {
      udid,
      ticket_id: record.ticket_id,
      machine_id: uuid(record.machine_id),
      workspace_id: uuid(record.workspace_id),
    };
  }

  private async records(): Promise<SimulatorClone[]> {
    let entries;
    try {
      if (!(await entry_stat(this.root))?.isDirectory()) return [];
      entries = await readdir(this.root, { withFileTypes: true });
    } catch (error) {
      // Ordinary workspace cleanup must still run if the clone directory is unreadable.
      console.warn('Cannot read simulator ownership records', error);
      return [];
    }
    const records: SimulatorClone[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      try {
        const record = this.read_record(entry.name);
        if (record) records.push(record);
      } catch {
        // An unreadable or incomplete record grants no ownership.
      }
    }
    return records;
  }

  async ticket_ids(): Promise<string[]> {
    return (await this.records()).map((record) => record.ticket_id);
  }

  async cleanup(
    states: ReadonlyMap<string, WorkspaceState>,
    guard: (
      state: WorkspaceState,
      workspace: WorkspaceIdentity,
      act: SimulatorCleanup,
    ) => Promise<void>,
  ): Promise<void> {
    for (const record of await this.records()) {
      const { ticket_id, udid, machine_id, workspace_id } = record;
      const state = states.get(ticket_id);
      if (state?.ended_at == null) continue;
      try {
        await guard(state, { machine_id, workspace_id }, async (idle) => {
          // Inspect after home approval. A device can boot while that request is in flight.
          const action = simulator_action(await inventory(this.simctl), udid);
          if (action === 'wait' || !idle()) return;
          // Clearing a checkout rotates its ID. The machine marker survives even folder removal.
          const current = this.read_record(udid + '.json');
          if (
            current?.ticket_id !== ticket_id ||
            current.machine_id !== machine_id ||
            current.workspace_id !== workspace_id ||
            read_workspace_machine(ticket_folder(this.tickets, ticket_id)) !== machine_id
          )
            return;
          if (action !== 'absent') await this.simctl(action, udid);
          if (action !== 'shutdown') await unlink(join(this.root, udid + '.json'));
        });
      } catch (error) {
        console.warn('Simulator cleanup deferred', udid, error);
      }
    }
  }
}
