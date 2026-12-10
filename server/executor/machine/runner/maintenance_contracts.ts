/** Cancelable maintenance and permanent shutdown share the command settlement owner. */
import type { Quiescence, WorkingTurn } from '../../wire.generated.ts';
import type { OutboxStore } from '../storage/outbox.ts';
import type { MachineCommandServiceContract } from './command_contracts.ts';
import type {
  MachineRetirementContract,
  MachineRetirementDependencies,
} from './retirement_contracts.ts';
import type { StopOptions } from '../../../lifecycle/contracts.ts';

export interface MachineMaintenanceDependencies extends MachineRetirementDependencies {
  /** Composition resolves the cycle before admission opens. No placeholder command owner. */
  readonly commands: () => MachineCommandServiceContract;
  readonly retirement: MachineRetirementContract;
  readonly outbox: Pick<OutboxStore, 'pending_count'>;
  /** A running command keeps an update waiting, as an agent turn does. */
  readonly command_runs: { running(): number };
  /** Permanent lifetime belongs to the final runner. The component fixture uses its actual native owner. */
  permanently_stopped(): boolean;
}
export interface MachineMaintenanceContract {
  readonly planned_update_replay: boolean;
  working_turns(): readonly WorkingTurn[];
  quiesce(signal: AbortSignal): Promise<Quiescence>;
  resume_after_cancelled_update(): void;
  begin_planned_replay(): void;
  planned_replay_finished(signal: AbortSignal): Promise<void>;
  finish_planned_replay(): void;
}
export interface MachineMaintenanceOperations {
  /** Capture actual operations synchronously before native cleanup can release their continuations.
   * Release replay waiters, join every admitted operation, and retain raw failures in the result. */
  finish_operations(options: StopOptions): Promise<readonly unknown[]>;
  settled_operations(): Promise<readonly unknown[]>;
}
