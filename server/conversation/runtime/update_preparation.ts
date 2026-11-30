/** What an owner update interrupts. */
import { HOME_MACHINE_ID } from '../../execution_identity.ts';
import { state_holds_work_in_flight } from './state.ts';
import type { SqliteProcessConversationSystem } from '../system.ts';

/** Named on the update card for information. It never refuses or delays an update. */
export function update_interrupted_work(
  host: SqliteProcessConversationSystem,
  machine_ids?: readonly string[],
): readonly string[] {
  const background = host.options.store.read_live_background_task_ids();
  const working = [...host.conversations].filter(
    ([identity, state]) => state_holds_work_in_flight(state) || background.has(identity),
  );
  const metadata = host.options.store.update_work_metadata(working.map(([identity]) => identity));
  const affected = machine_ids === undefined ? null : new Set(machine_ids);
  return [
    ...new Set(
      working
        .filter(
          ([identity]) =>
            affected === null || affected.has(metadata.get(identity)?.[1] ?? HOME_MACHINE_ID),
        )
        .map(
          ([identity, state]) =>
            metadata.get(identity)?.[0] ?? `${state.record.backend_key} conversation`,
        ),
    ),
  ];
}
