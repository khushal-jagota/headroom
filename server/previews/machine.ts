/** Native preview custody belongs to the machine that runs the Ticket. The Chief names the
 * Ticket; the home reserves the address and asks this machine to register a port for it. */
import type { StopOptions } from '../lifecycle/contracts.ts';
import { observe_shutdown } from '../conversation/shutdown.ts';
import { ServerLifecycleError } from '../lifecycle/contracts.ts';
import { realpath } from 'node:fs/promises';
import { ticket_folder, ticket_worktree } from '../files/logic/ticket_folder.ts';
import net from 'node:net';
import { once } from 'node:events';
import type { Duplex } from 'node:stream';
import type { MachineHttpClient } from '../executor/machine/transport/http.ts';
import type { PreviewRequest, PreviewResult } from '../executor/wire.generated.ts';
import { PreviewError, type ProcessIdentity } from './contracts.ts';
import { process_inspector } from './platform.ts';
import { PreviewRelay } from './relay.ts';
import { require_port } from './logic/eligibility.ts';
import { CONNECT_SECONDS, RESERVED_PANELS_PORT, LIFECYCLE_SECONDS } from './config.ts';
interface Prepared {
  ticket_id: string;
  ended: boolean;
  generation: string;
  worktree: string;
  relay?: PreviewRelay;
  process?: ProcessIdentity;
}
export class MachinePreviews {
  private readonly inspector = process_inspector();
  private readonly prepared = new Map<string, Prepared>();
  private readonly operations = new Set<Promise<unknown>>();
  private readonly sockets = new Set<net.Socket>();
  private timer: ReturnType<typeof setInterval>;
  private closed = false;
  private closing: Promise<void> | undefined;
  readonly client: MachineHttpClient;
  readonly ticket_folders: string;
  constructor(client: MachineHttpClient, ticket_folders: string) {
    this.client = client;
    this.ticket_folders = ticket_folders;
    let checking = false;
    this.timer = setInterval(() => {
      if (checking || this.closed) return;
      checking = true;
      const task = Promise.all(
        [...this.prepared.values()].map(async (entry) => {
          if (!entry.process || !entry.relay) return;
          try {
            await this.check(entry);
          } catch {
            this.end(entry);
          }
        }),
      ).finally(() => {
        checking = false;
      });
      this.own(task);
    }, LIFECYCLE_SECONDS * 1000);
    this.timer.unref();
  }
  private own<T>(task: Promise<T>): Promise<T> {
    this.operations.add(task);
    void task.then(
      () => this.operations.delete(task),
      () => this.operations.delete(task),
    );
    return task;
  }
  /** Answer the home's request. A refusal is the answer, not a machine failure. */
  async register(request: PreviewRequest): Promise<PreviewResult> {
    try {
      await this.own(this.open(request));
      return { error: null };
    } catch (error) {
      if (error instanceof ServerLifecycleError) throw error;
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }
  private async open(request: PreviewRequest): Promise<void> {
    if (this.closed) throw new PreviewError('Previews are stopped.', 503);
    const { ticket_id, generation, port } = request;
    if (!/^t_[0-9a-z]+$/.test(ticket_id)) throw new PreviewError('The Ticket ID is invalid.');
    require_port(port, RESERVED_PANELS_PORT);
    let worktree: string;
    try {
      worktree = await realpath(ticket_worktree(ticket_folder(this.ticket_folders, ticket_id)));
    } catch (cause) {
      throw new PreviewError('This machine has no worktree for the Ticket.', 409, { cause });
    }
    const previous = this.prepared.get(ticket_id);
    if (previous) this.end(previous);
    const entry: Prepared = { ticket_id, ended: false, generation, worktree };
    this.prepared.set(ticket_id, entry);
    let socket: Awaited<ReturnType<MachineHttpClient['preview_channel']>>;
    try {
      entry.process = await this.inspector.discover(port, worktree);
      await this.check(entry);
      socket = await this.client.preview_channel(generation, port);
    } catch (error) {
      if (this.prepared.get(ticket_id) === entry) this.prepared.delete(ticket_id);
      throw error;
    }
    if (this.closed || this.prepared.get(ticket_id) !== entry) {
      socket.terminate();
      throw new PreviewError('The preview registration was replaced.');
    }
    entry.relay = new PreviewRelay(socket, (stream) => this.own(this.connect(entry, stream)));
    socket.once('close', () => this.end(entry));
  }
  private async check(entry: Prepared): Promise<void> {
    if (
      this.closed ||
      entry.ended ||
      this.prepared.get(entry.ticket_id) !== entry ||
      !entry.process ||
      (await realpath(entry.worktree)) !== entry.worktree
    )
      throw new PreviewError('Preview worktree is unavailable.', 410);
    await this.inspector.check(entry.process);
  }
  private async connect(entry: Prepared, stream: Duplex): Promise<void> {
    let socket: net.Socket | undefined;
    const require_open = (): void => {
      if (
        stream.destroyed ||
        this.closed ||
        entry.ended ||
        this.prepared.get(entry.ticket_id) !== entry
      )
        throw new PreviewError('Preview connection ended.', 410);
    };
    // Close can precede any awaited inspection or the creation of the local socket.
    stream.once('close', () => socket?.destroy(new PreviewError('Preview connection ended.', 410)));
    try {
      require_open();
      await this.check(entry);
      require_open();
      socket = new net.Socket();
      const connected = socket;
      this.sockets.add(connected);
      this.own(new Promise<void>((resolve) => connected.once('close', () => resolve())));
      connected.on('error', () => stream.destroy());
      connected.once('close', () => {
        this.sockets.delete(connected);
        stream.destroy();
      });
      connected.setNoDelay();
      connected.connect({ host: '127.0.0.1', port: entry.process!.port });
      connected.pause();
      await once(connected, 'connect', { signal: AbortSignal.timeout(CONNECT_SECONDS * 1000) });
      require_open();
      await this.inspector.connected(entry.process!, connected.localPort!);
      require_open();
      await this.check(entry);
      require_open();
      connected.pipe(stream).pipe(connected);
      connected.resume();
    } catch (error) {
      socket?.destroy();
      stream.destroy();
      throw error;
    }
  }
  private end(entry: Prepared): void {
    entry.ended = true;
    entry.relay?.close();
    entry.relay = undefined;
  }
  stop(options?: StopOptions): Promise<void> {
    if (!this.closing) {
      this.closed = true;
      clearInterval(this.timer);
      for (const entry of this.prepared.values()) this.end(entry);
      for (const socket of this.sockets) socket.destroy();
      this.closing = this.settled();
    }
    return options
      ? observe_shutdown(
          this.closing,
          options,
          'Preview work remains unfinished at the shutdown deadline.',
        )
      : this.closing;
  }
  async settled(): Promise<void> {
    while (this.operations.size) await Promise.allSettled([...this.operations]);
  }
}
