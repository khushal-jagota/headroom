/** The Chief names a Ticket. The server keeps its preview address; the Ticket's machine checks
 * the listener against that Ticket's worktree and opens the relay. */
import { RemotePreviews, type PreviewMachine } from './remote.ts';
import type { Database } from '../core/database/contracts.ts';
import { PreviewError, type PreviewRecord } from './contracts.ts';
import type { PreviewRequest } from '../executor/wire.generated.ts';
import { eligibility } from './data.ts';
import { require_port } from './logic/eligibility.ts';
import { RESERVED_PANELS_PORT } from './config.ts';

/** The machines that run Tickets, reached through their command mailboxes. */
export interface PreviewMachines {
  /** The machine's current process. Refuses an away machine or one without Ticket previews. */
  preview_machine(machine_id: string): PreviewMachine;
  /** Ask the machine to check the listener and open the relay. Resolves once it answers. */
  register_preview(machine_id: string, request: PreviewRequest): Promise<void>;
}

export class PreviewService {
  readonly remote: RemotePreviews;
  private readonly database: Database;
  private readonly machines: PreviewMachines | null;
  private rechecks_sealed = false;
  constructor(database: Database, public_origin: string, machines: PreviewMachines | null = null) {
    this.database = database;
    this.machines = machines;
    this.remote = new RemotePreviews(database, public_origin);
  }
  async start(): Promise<void> {}
  private ticket_machine(ticket_id: string): string {
    if (!this.machines) throw new PreviewError('Machine previews are unavailable.', 503);
    return this.database.read((sql) => eligibility(sql, ticket_id)).machine_id;
  }
  prepare(ticket_id: string): object {
    const machine_id = this.ticket_machine(ticket_id);
    return this.remote.prepare(ticket_id, this.machines!.preview_machine(machine_id));
  }
  async register(ticket_id: string, port: number): Promise<object> {
    require_port(port, RESERVED_PANELS_PORT);
    const machine_id = this.ticket_machine(ticket_id);
    const { generation } = this.remote.prepared(ticket_id);
    try {
      await this.machines!.register_preview(machine_id, { ticket_id, generation, port });
    } catch (error) {
      // An unavailable machine can still answer late. End the generation, so a late
      // relay cannot make live a preview that the Chief was told had failed.
      if (error instanceof PreviewError && error.status_code === 503)
        this.remote.withdraw(generation, "The Ticket's machine did not register the preview.");
      throw error;
    }
    return this.remote.result(this.remote.check(ticket_id, generation));
  }
  show(ticket_id: string): object {
    return this.remote.show(ticket_id);
  }
  stop(ticket_id: string): PreviewRecord | null {
    return this.remote.stop(ticket_id);
  }
  async check(ticket_id: string, generation: string): Promise<PreviewRecord> {
    return this.remote.check(ticket_id, generation);
  }
  async recheck_all(): Promise<string[]> {
    return this.rechecks_sealed ? [] : this.remote.recheck();
  }
  seal_rechecks(): void {
    this.rechecks_sealed = true;
  }
  seal(): void {
    this.remote.close();
    this.seal_rechecks();
  }
  async settled(): Promise<void> {}
}
