/** App-launcher launch steps are diagnostic evidence. They never decide custody. */
import { monotonic_seconds } from '../../../lifecycle/configuration.ts';
import { INSPECTION_SECONDS } from '../../../worker_supervision/config.ts';
import type { WorkerProcessRecord } from '../../../worker_supervision/contracts.ts';
import * as records from '../../../worker_supervision/records.ts';

/** Adds a step to a record that the caller writes under its own lock. */
export function add_launch_step(record: WorkerProcessRecord, step: string): void {
  record.launch_steps = [...(record.launch_steps ?? []), { step, at: Date.now() }];
}
/** Best effort: a step that cannot be recorded never fails the launch. */
export async function record_launch_step(record_path: string, step: string): Promise<void> {
  try {
    await records.locked(record_path, monotonic_seconds() + INSPECTION_SECONDS, async () => {
      const record = await records.read(record_path);
      add_launch_step(record, step);
      await records.write(record_path, record);
    });
  } catch (error) {
    console.warn(`App-launcher launch step ${step} was not recorded:`, error);
  }
}
/** For example "steps: proxy_started 0.00s, app_usable +0.01s, app_bootstrapped +12.40s". */
export function launch_step_summary(record: WorkerProcessRecord): string {
  const steps = record.launch_steps ?? [];
  if (!steps.length) return 'no launch steps recorded';
  const first = steps[0]!.at;
  return `steps: ${steps
    .map(({ step, at }, index) => `${step} ${index ? '+' : ''}${((at - first) / 1000).toFixed(2)}s`)
    .join(', ')}`;
}
