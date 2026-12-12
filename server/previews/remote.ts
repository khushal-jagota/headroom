/** The server keeps preview destinations; native process evidence stays on the machine. */
import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import type { Database } from '../core/database/contracts.ts';
import { eligibility } from './data.ts';
import { PreviewError, type PreviewRecord } from './contracts.ts';
import { base_path } from './contracts.ts';
import { PreviewRelay, preview_end_reason } from './relay.ts';
import { CHUNK_BYTES, RESERVED_PANELS_PORT } from './config.ts';
import { require_port } from './logic/eligibility.ts';
import { SERVER_LOCATION_HEADER } from '../server_link/contracts.ts';
import { read_server_location } from '../server_link/data.ts';
export interface PreviewMachine {
  readonly machine_id: string;
  readonly incarnation: string;
  readonly protocol: string;
  readonly require_current: () => void;
  /** Whether the machine's presence still holds it present. */
  readonly present: () => boolean;
}
interface Entry {
  record: PreviewRecord;
  machine: PreviewMachine;
  relay?: PreviewRelay;
}
export class RemotePreviews {
  private readonly entries = new Map<string, Entry>();
  private readonly server = new WebSocketServer({
    noServer: true,
    maxPayload: CHUNK_BYTES + 4,
    perMessageDeflate: false,
  });
  private readonly epoch = randomBytes(16).toString('hex');
  private closed = false;
  readonly database: Database;
  readonly origin: string;
  constructor(database: Database, origin: string) {
    this.database = database;
    this.origin = origin.replace(/\/+$/, '');
    this.server.on('headers', (headers) => {
      const location = database.read((sql) => read_server_location(sql)!);
      headers.push(
        `${SERVER_LOCATION_HEADER}: ${Buffer.from(JSON.stringify(location)).toString('base64url')}`,
      );
    });
  }
  private eligible(ticket_id: string, machine: PreviewMachine): void {
    if (this.closed) throw new PreviewError('Previews are stopped.', 503);
    if (!this.origin.startsWith('https://'))
      throw new PreviewError(
        'Application previews require configured trusted Tailscale ingress.',
        503,
      );
    machine.require_current();
    const ticket = this.database.read((sql) => eligibility(sql, ticket_id));
    if (ticket.terminal || ticket.machine_id !== machine.machine_id)
      throw new PreviewError('The Ticket no longer runs on this machine.', 410);
  }
  private end(entry: Entry, reason: string): void {
    if (entry.record.state === 'ended') return;
    entry.record.state = 'ended';
    entry.record.ended_reason = reason;
    const relay = entry.relay;
    entry.relay = undefined;
    console.info('Preview ended on home', entry.record.ticket_id, entry.record.generation, reason);
    relay?.close(reason);
  }
  private latest(ticket_id: string): Entry | undefined {
    return [...this.entries.values()].reverse().find((e) => e.record.ticket_id === ticket_id);
  }
  /** Reserve a fresh generation on the Ticket's machine. It replaces the Ticket's previous one. */
  prepare(ticket_id: string, machine: PreviewMachine): object {
    this.eligible(ticket_id, machine);
    const previous = this.latest(ticket_id);
    if (previous) {
      this.end(previous, 'Replaced by a new preparation.');
      this.entries.delete(previous.record.generation);
    }
    const record: PreviewRecord = {
      ticket_id,
      generation: randomBytes(16).toString('hex'),
      public_origin: this.origin,
      server_epoch: this.epoch,
      created_at: Math.floor(Date.now() / 1000),
      state: 'prepared',
      ended_reason: null,
      worktree: '',
      process: null,
      machine_id: machine.machine_id,
    };
    this.entries.set(record.generation, { record, machine });
    return this.result(record);
  }
  /** The Ticket's latest generation, or null. A registration request names this one. */
  prepared(ticket_id: string): PreviewRecord {
    const entry = this.latest(ticket_id);
    if (!entry || entry.record.state !== 'prepared')
      throw new PreviewError('Prepare a new preview address before registration.');
    return entry.record;
  }
  show(ticket_id: string): object {
    const entry = this.latest(ticket_id);
    if (!entry) return { preview: null };
    if (entry.record.state === 'active') {
      try {
        this.check(ticket_id, entry.record.generation);
      } catch {
        // check() ended it and recorded why.
      }
    }
    return this.result(entry.record);
  }
  /** End one generation if it is still current, leaving any newer one alone. */
  withdraw(generation: string, reason: string): void {
    const entry = this.entries.get(generation);
    if (entry) this.end(entry, reason);
  }
  stop(ticket_id: string): PreviewRecord | null {
    const entry = this.latest(ticket_id);
    if (!entry) return null;
    this.end(entry, 'The preview was stopped.');
    return entry.record;
  }
  result(record: PreviewRecord): object {
    const { worktree: _worktree, process: _process, target_port: _port, ...public_record } = record;
    return {
      ...public_record,
      base_path: base_path(record),
      url: record.public_origin + base_path(record),
    };
  }
  has(generation: string): boolean {
    const entry = this.entries.get(generation);
    return entry !== undefined && entry.record.state !== 'ended';
  }
  check(ticket_id: string, generation: string): PreviewRecord {
    const entry = this.entries.get(generation);
    if (!entry || entry.record.ticket_id !== ticket_id)
      throw new PreviewError('This preview address has expired.', 410);
    if (entry.record.state === 'ended') throw new PreviewError(entry.record.ended_reason!, 410);
    try {
      this.eligible(ticket_id, entry.machine);
      if (entry.record.state !== 'active' || !entry.relay)
        throw new PreviewError('The preview application is not registered.', 410);
    } catch (error) {
      const reason =
        error instanceof PreviewError ? error.message : 'The Ticket or machine is unavailable.';
      this.end(entry, reason);
      throw new PreviewError(reason, 410, { cause: error });
    }
    return entry.record;
  }
  async connect(record: PreviewRecord): Promise<Duplex> {
    this.check(record.ticket_id, record.generation);
    return this.entries.get(record.generation)!.relay!.connect();
  }
  upgrade(
    machine: PreviewMachine,
    generation: string,
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): void {
    const entry = this.entries.get(generation);
    if (
      !entry ||
      entry.record.state !== 'prepared' ||
      entry.machine.machine_id !== machine.machine_id ||
      entry.machine.incarnation !== machine.incarnation
    )
      throw new PreviewError('This preview preparation has ended.', 410);
    this.eligible(entry.record.ticket_id, machine);
    const port = Number(new URL(request.url!, 'http://executor').searchParams.get('port'));
    require_port(port, RESERVED_PANELS_PORT);
    if (!Number.isInteger(port)) throw new PreviewError('Preview port is invalid.');
    this.server.handleUpgrade(request, socket, head, (ws) => {
      if (this.entries.get(generation) !== entry || entry.record.state !== 'prepared') {
        ws.terminate();
        return;
      }
      entry.record.target_port = port;
      entry.record.state = 'active';
      const relay = new PreviewRelay(ws);
      entry.relay = relay;
      ws.once('close', (code, reason) => {
        const stated = preview_end_reason(code, reason) ?? relay.local_reason;
        if (stated) return this.end(entry, stated);
        let present: boolean;
        try {
          entry.machine.require_current();
          present = entry.machine.present();
        } catch {
          present = false;
        }
        console.info(
          'Preview channel closed without a reason on home',
          entry.record.ticket_id,
          entry.record.generation,
          { code, machine_present: present },
        );
        this.end(
          entry,
          // A crashed machine can still look present until its lease expires, so claim only the code.
          present
            ? `The preview channel closed without a reason (code ${code}).`
            : 'The preview machine disconnected.',
        );
      });
    });
  }
  recheck(): string[] {
    const ended: string[] = [];
    for (const entry of this.entries.values()) {
      if (entry.record.state === 'ended') continue;
      try {
        this.eligible(entry.record.ticket_id, entry.machine);
      } catch (error) {
        this.end(
          entry,
          error instanceof PreviewError ? error.message : 'The Ticket or machine is unavailable.',
        );
        ended.push(entry.record.generation);
      }
    }
    return ended;
  }
  close(): void {
    this.closed = true;
    for (const entry of this.entries.values()) this.end(entry, 'Previews stopped.');
    this.entries.clear();
    this.server.close();
  }
}
