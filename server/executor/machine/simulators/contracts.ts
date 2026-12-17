import type { WorkspaceStatesReply } from '../../wire.generated.ts';
import type { WorkspaceIdentity } from '../../../ticket_workspaces/contracts.ts';

export interface SimulatorClone extends WorkspaceIdentity {
  readonly issuer: string;
  readonly created_at: number;
  readonly ticket_id: string;
  readonly udid: string;
}
export type SimulatorKeyLookup = (
  ticket_id: string,
  issuer: string,
) => Promise<WorkspaceStatesReply>;
export interface SignedClone {
  readonly record: SimulatorClone;
  readonly signature: string;
  readonly public_key: string;
}

export interface SimulatorDevice {
  readonly udid: string;
  readonly state: unknown;
  readonly isAvailable: unknown;
}
export type Simctl = (...args: string[]) => Promise<string>;

export type SimulatorCleanup = (idle: () => boolean) => Promise<void>;
