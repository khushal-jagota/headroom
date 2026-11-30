/** Required production handoffs. Scripted proofs supply the same explicit dependencies. */
import type { TestCompositionContext } from '../core/start.ts';
import type { MachineUpdateServiceContract } from './updates/machine/contracts.ts';
import type { EnvironmentOperations } from './runtime.ts';

export interface ExecutorUpdateBindings {
  bind_updates(service: MachineUpdateServiceContract): void;
}
export interface ProductionEnvironmentDependencies {
  /** Null is genuine absence, valid only when config.executor_id is null. */
  readonly executor: ExecutorUpdateBindings | null;
  readonly application_root: string;
}
/** Production requires this explicit adapter. There is no successful missing adapter. */
export type ProductionEnvironmentFactory = (
  context: TestCompositionContext,
  dependencies: ProductionEnvironmentDependencies,
) => Promise<EnvironmentOperations>;
