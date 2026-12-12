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
import { PreviewError, PreviewListenerLost, type ProcessIdentity } from './contracts.ts';
import { process_inspector } from './platform.ts';
import { PreviewRelay, preview_end_reason } from './relay.ts';
import { require_port } from './logic/eligibility.ts';
import {
  CONNECT_SECONDS,
  RESERVED_PANELS_PORT,
  LIFECYCLE_SECONDS,
  LISTENER_RESTART_SECONDS,
} from './config.ts';
interface Prepared {
  ticket_id: string;
  ended: boolean;
  generation: string;
  worktree: string;
  relay?: PreviewRelay;
  process?: ProcessIdentity;
  restart_deadline?: number;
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
        [...this.prepared.values()].map((entry) => this.recheck(entry)),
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
    if (previous) this.end(previous, 'Replaced by a new registration.');
    const entry: Prepared = { ticket_id, ended: false, generation, worktree };
    this.prepared.set(ticket_id, entry);
    let socket: Awaited<ReturnType<MachineHttpClient['preview_channel']>>;
    try {
      entry.process = await this.inspector.discover(port, worktree);
      await this.check(entry, entry.process);
      socket = await this.client.preview_channel(generation, port);
    } catch (error) {
      if (this.prepared.get(ticket_id) === entry) this.prepared.delete(ticket_id);
      throw error;
    }
    if (this.closed || this.prepared.get(ticket_id) !== entry) {
      socket.terminate();
      throw new PreviewError('The preview registration was replaced.');
    }
    const relay = new PreviewRelay(socket, (stream) => this.own(this.connect(entry, stream)));
    entry.relay = relay;
    socket.once('close', (code, reason) => {
      const stated = preview_end_reason(code, reason);
      if (stated) return this.end(entry, stated);
      // The home sent no reason. Log what this side saw, so the cause is not lost.
      console.info('Preview channel closed without a reason on machine', ticket_id, generation, {
        code,
        local_reason: relay.local_reason ?? null,
      });
      this.end(entry, relay.local_reason ?? `The preview home disconnected with code ${code}.`);
    });
  }
  private async require_worktree(entry: Prepared): Promise<void> {
    const worktree = await realpath(entry.worktree).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined;
      throw error;
    });
    if (
      this.closed ||
      entry.ended ||
      this.prepared.get(entry.ticket_id) !== entry ||
      worktree !== entry.worktree
    )
      throw new PreviewError('Preview worktree is unavailable.', 410);
  }
  private async check(entry: Prepared, identity: ProcessIdentity): Promise<void> {
    await this.require_worktree(entry);
    await this.inspector.check(identity);
  }
  private async recheck(entry: Prepared): Promise<void> {
    const { process: identity, restart_deadline } = entry;
    if (!identity || !entry.relay) return;
    try {
      if (restart_deadline === undefined) {
        await this.check(entry, identity);
        return;
      }
      if (performance.now() < restart_deadline) {
        await this.require_worktree(entry);
        const replacement = await this.inspector
          .discover(identity.port, entry.worktree)
          .catch(() => undefined);
        if (replacement) {
          await this.require_worktree(entry);
          if (performance.now() < restart_deadline) {
            entry.process = replacement;
            entry.restart_deadline = undefined;
            return;
          }
        }
      }
      if (performance.now() >= restart_deadline)
        this.end(entry, `The app stopped listening on port ${identity.port}.`);
    } catch (error) {
      if (entry.ended) return;
      if (error instanceof PreviewListenerLost)
        entry.restart_deadline = performance.now() + LISTENER_RESTART_SECONDS * 1000;
      else if (error instanceof PreviewError && error.status_code === 410)
        this.end(entry, error.message);
    }
  }
  private async connect(entry: Prepared, stream: Duplex): Promise<void> {
    const identity = entry.process!;
    let socket: net.Socket | undefined;
    const require_open = (): void => {
      if (
        stream.destroyed ||
        this.closed ||
        entry.ended ||
        this.prepared.get(entry.ticket_id) !== entry
      )
        throw new PreviewError('Preview connection ended.', 410);
      if (entry.restart_deadline !== undefined || entry.process !== identity)
        throw new PreviewError('The preview listener is being checked.', 503);
    };
    // Close can precede any awaited inspection or the creation of the local socket.
    stream.once('close', () => socket?.destroy(new PreviewError('Preview connection ended.', 410)));
    try {
      require_open();
      await this.check(entry, identity);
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
      connected.connect({ host: '127.0.0.1', port: identity.port });
      connected.pause();
      await once(connected, 'connect', { signal: AbortSignal.timeout(CONNECT_SECONDS * 1000) });
      require_open();
      await this.inspector.connected(identity, connected.localPort!);
      require_open();
      await this.check(entry, identity);
      require_open();
      connected.pipe(stream).pipe(connected);
      connected.resume();
    } catch (error) {
      socket?.destroy();
      stream.destroy();
      throw error;
    }
  }
  private end(entry: Prepared, reason: string): void {
    if (entry.ended) return;
    entry.ended = true;
    if (this.prepared.get(entry.ticket_id) === entry) this.prepared.delete(entry.ticket_id);
    const relay = entry.relay;
    entry.relay = undefined;
    if (!relay) return;
    console.info('Preview ended on machine', entry.ticket_id, entry.generation, reason);
    relay.close(reason);
  }
  stop(options?: StopOptions): Promise<void> {
    if (!this.closing) {
      this.closed = true;
      clearInterval(this.timer);
      for (const entry of this.prepared.values()) this.end(entry, 'The preview machine stopped.');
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
