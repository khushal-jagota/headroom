/** One real Mac service shares the runtime's store and invocation owner. */
import type { MachineUpdateComposition, MachineUpdateCompositionContext } from './contracts.ts';
import { MachineUpdateService } from './service.ts';
export function create_machine_update_composition(
  context: MachineUpdateCompositionContext,
): MachineUpdateComposition {
  const service = new MachineUpdateService(context);
  return {
    service,
    operations: {
      machine_states: (release) => service.machine_states(release),
      retry_machine: (machine_id, attempt_id) => service.retry_machine(machine_id, attempt_id),
      prepare: (release) => service.prepare(release),
      prepare_home: (release) => service.prepare_home(release),
    },
  };
}
