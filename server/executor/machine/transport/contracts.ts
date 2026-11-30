/** HTTP custody ports. Wire values remain with the generated shared contract. */
import type { ConnectionOptions } from 'node:tls';
import type { IncomingMessage } from 'node:http';
import type { ServerLinkAdmission } from '../../../server_link/contracts.ts';
import type { MachineHttpConnectorSettings } from '../configuration.ts';

export type MachineLoop = 'lease' | 'poll' | 'outcomes' | 'items' | 'downloads' | 'reads' | 'live';
export interface HttpRequest {
  readonly loop: MachineLoop;
  readonly method: string;
  readonly path: string;
  readonly timeout?: number;
  readonly read_timeout?: number;
  readonly stall_timeout?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: Uint8Array | AsyncIterable<Uint8Array>;
  readonly byte_count?: number;
  readonly signal?: AbortSignal;
}
export interface MachineHttpOptions {
  readonly server_link?: ServerLinkAdmission;
  readonly tls?: Pick<ConnectionOptions, 'ca' | 'cert' | 'key' | 'servername'>;
}
export type ReplyReader<T> = (response: IncomingMessage) => Promise<T>;
export type ConnectorTable = Readonly<Record<MachineLoop, MachineHttpConnectorSettings>>;
