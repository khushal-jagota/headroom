import { createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, readdir, rename, unlink, writeFile } from 'node:fs/promises';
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
} from '../../../ticket_workspaces/filesystem/shared.ts';
import { SIMULATOR_RETRY_SECONDS, type ExecutorPaths } from '../configuration.ts';
import { simulator_action } from './logic/retirement.ts';
import type {
  Simctl,
  SignedClone,
  SimulatorClone,
  SimulatorCleanup,
  SimulatorKeyLookup,
} from './contracts.ts';
import { device_id, inventory } from './simctl.ts';

const ticket_pattern = new RegExp(`^${TICKET_ID_PATTERN}$`);

// No secret on the Worker's filesystem. The home pins this executor's public
// key before the first Ticket assignment. Later executors can verify receipts without access to the signing key.
export class SimulatorClones {
  private readonly root: string;
  private readonly tickets: string;
  private readonly simctl: Simctl;
  private readonly issuer: string;
  private readonly lookup: SimulatorKeyLookup;
  readonly #keys = generateKeyPairSync('ed25519');
  readonly public_key = this.#keys.publicKey.export({ format: 'jwk' }).x!;

  constructor(paths: ExecutorPaths, simctl: Simctl, issuer: string, lookup: SimulatorKeyLookup) {
    this.root = join(paths.root, 'simulator-clones');
    this.tickets = paths.ticket_folders;
    this.simctl = simctl;
    this.issuer = issuer;
    this.lookup = lookup;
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
    // Do not create a device unless the home can authenticate this receipt after a restart.
    const home = await this.lookup(ticket_id, this.issuer);
    if (home.simulator_public_key !== this.public_key)
      throw new Error('The home cannot verify this executor’s simulator records.');
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    if (!(await entry_stat(this.root))?.isDirectory())
      throw new Error('Invalid simulator directory');
    const before = await inventory(this.simctl);
    if (before.filter((device) => device.udid === original).length !== 1)
      throw new Error('Unknown or ambiguous source simulator');
    const udid = device_id(await this.simctl('clone', original, 'Panels ' + ticket_id));
    if (before.some((device) => device.udid === udid)) throw new Error('Simulator already existed');
    const record: SimulatorClone = {
      ...actual,
      ticket_id,
      udid,
      issuer: this.issuer,
      created_at: Math.floor(home.at_vps_ms / 1000),
    };
    const signature = sign(
      null,
      Buffer.from(JSON.stringify(record)),
      this.#keys.privateKey,
    ).toString('base64url');
    const receipt: SignedClone = { record, signature, public_key: this.public_key };
    try {
      await writeFile(join(this.root, udid + '.json'), JSON.stringify(receipt), {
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

  // Local signature checks reject edits. Only the home can authenticate the signer.
  private read_record(name: string): SignedClone | null {
    const path = join(this.root, name);
    if (!stat_sync(this.root)?.isDirectory()) return null;
    const file = stat_sync(path);
    if (!file?.isFile() || file.size > 4096) return null;
    const receipt: SignedClone = JSON.parse(readFileSync(path, 'utf8'));
    const { record, signature, public_key } = receipt;
    if (
      name !== device_id(record.udid) + '.json' ||
      typeof record.ticket_id !== 'string' ||
      !ticket_pattern.test(record.ticket_id) ||
      typeof record.issuer !== 'string' ||
      typeof signature !== 'string' ||
      typeof public_key !== 'string'
    )
      return null;
    const key = createPublicKey({
      format: 'jwk',
      key: { kty: 'OKP', crv: 'Ed25519', x: public_key },
    });
    const bytes = Buffer.from(signature, 'base64url');
    if (
      bytes.toString('base64url') !== signature ||
      !verify(null, Buffer.from(JSON.stringify(record)), key, bytes)
    )
      return null;
    return receipt;
  }

  private async records(): Promise<SignedClone[]> {
    let entries;
    try {
      if (!(await entry_stat(this.root))?.isDirectory()) return [];
      entries = await readdir(this.root, { withFileTypes: true });
    } catch (error) {
      console.warn('Cannot read simulator ownership records', error);
      return [];
    }
    const records: SignedClone[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      try {
        const receipt = this.read_record(entry.name);
        if (receipt) records.push(receipt);
      } catch {
        // An unreadable or incomplete record grants no ownership.
      }
    }
    return records;
  }

  async ticket_ids(): Promise<string[]> {
    return (await this.records()).map(({ record }) => record.ticket_id);
  }

  private current(receipt: SignedClone): boolean {
    const { machine_id, udid } = receipt.record;
    return (
      this.read_record(udid + '.json')?.signature === receipt.signature &&
      read_workspace_machine(this.tickets) === machine_id
    );
  }

  async cleanup(
    states: ReadonlyMap<string, WorkspaceState>,
    now: number,
    guard: (
      state: WorkspaceState,
      workspace: WorkspaceIdentity,
      act: SimulatorCleanup,
    ) => Promise<void>,
  ): Promise<{ ticket_id: string; udid: string }[]> {
    const expired: { ticket_id: string; udid: string }[] = [];
    for (const receipt of await this.records()) {
      const { ticket_id, udid, machine_id, workspace_id, issuer } = receipt.record;
      const state = states.get(ticket_id);
      if (!state || (!state.deleted && state.ended_at === null)) continue;
      try {
        // Expiry only archives a local record. It needs neither the old issuer
        // nor the root marker, and never authorizes a device operation.
        const path = join(this.root, udid + '.json');
        const since = Math.max(state.ended_at ?? 0, receipt.record.created_at);
        if (now - since >= SIMULATOR_RETRY_SECONDS) {
          if (this.read_record(udid + '.json')?.signature !== receipt.signature) continue;
          await rename(path, path + '.expired');
          expired.push({ ticket_id, udid });
          console.warn(
            `Simulator record expired for ${ticket_id}, device ${udid}. Manual review required.`,
          );
          continue;
        }
        const home = await this.lookup(ticket_id, issuer);
        if (home.simulator_public_key !== receipt.public_key || !this.current(receipt)) continue;
        await guard(state, { machine_id, workspace_id }, async (idle) => {
          if (!idle() || !this.current(receipt)) return;
          // A device can boot during home approval. Inspect it only after that decision.
          const action = simulator_action(await inventory(this.simctl), udid);
          if (action === 'wait' || !idle() || !this.current(receipt)) return;
          if (action !== 'absent') await this.simctl(action, udid);
          if (action !== 'shutdown') await unlink(path);
        });
      } catch (error) {
        console.warn('Simulator cleanup deferred', udid, error);
      }
    }
    return expired;
  }
}
