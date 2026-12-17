import type { WorkspaceIdentity } from '../../../ticket_workspaces/contracts.ts';

export interface SimulatorClone extends WorkspaceIdentity {
  readonly ticket_id: string;
  readonly udid: string;
}
export interface SimulatorDevice {
  readonly udid: string;
  readonly state: unknown;
  readonly isAvailable: unknown;
}
export type Simctl = (...args: string[]) => Promise<string>;

export type SimulatorInspection = () => Promise<(() => Promise<void>) | null>;
