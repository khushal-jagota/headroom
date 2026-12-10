/** Registry and transport boundary for application previews. */
export class PreviewError extends Error {
  readonly status_code: number;
  constructor(message: string, status_code = 409, options?: ErrorOptions) {
    super(message, options);
    this.status_code = status_code;
  }
}
/** The pinned listener or its process disappeared. Only this 410 allows rediscovery. */
export class PreviewListenerLost extends PreviewError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, 410, options);
  }
}
export interface ProcessIdentity {
  boot_id: string;
  pid: number;
  start_ticks: number | bigint;
  listener_inode: number | bigint;
  port: number;
  worktree: string;
}
export interface PreviewRecord {
  ticket_id: string;
  generation: string;
  worktree: string;
  public_origin: string;
  server_epoch: string;
  created_at: number;
  state: 'prepared' | 'active' | 'ended';
  ended_reason: string | null;
  process: ProcessIdentity | null;
  machine_id?: string;
  target_port?: number;
}
export interface TicketEligibility {
  ticket_id: string;
  terminal: boolean;
  machine_id: string;
}
export const base_path = (record: PreviewRecord): string =>
  `/dev/tickets/${record.ticket_id}/${record.generation}/`;
export function port(record: PreviewRecord): number {
  if (record.target_port !== undefined) return record.target_port;
  if (!record.process) throw new PreviewError('Preview application is not registered.', 410);
  return record.process.port;
}
export type Header = [string, string];

export type PreviewSessionKind = 'http' | 'websocket';

export interface ProcessInspector {
  discover(port: number, worktree: string): Promise<ProcessIdentity>;
  check(identity: ProcessIdentity): Promise<void>;
  connected(identity: ProcessIdentity, local_port: number): Promise<void>;
}
