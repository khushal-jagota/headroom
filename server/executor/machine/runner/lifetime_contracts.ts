/** Permanent custody joins the cancelable controller and every producer before storage closes. */
import type { StopOptions } from '../../../lifecycle/contracts.ts';
import type { MachineCommandServiceContract } from './command_contracts.ts';
import type { MachineMaintenanceOperations } from './maintenance_contracts.ts';
import type {
  MachineRetirementContract,
  MachineRetirementDependencies,
} from './retirement_contracts.ts';

export interface MachineRunnerLifetimeDependencies extends MachineRetirementDependencies {
  readonly commands: () => MachineCommandServiceContract;
  readonly maintenance: MachineMaintenanceOperations;
  readonly retirement: MachineRetirementContract;
  on_failure(error: Error): void;
}
export interface MachineRunnerLifetimeContract {
  readonly permanently_stopped: boolean;
  /** Resource faults seal admission before the host starts its owned cleanup. */
  seal(): void;
  stop(options: StopOptions): Promise<void>;
  /** Current actual stop attempt. Failure retains retry work; only success certifies completion. */
  settled(): Promise<void>;
}
