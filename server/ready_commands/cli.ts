/** `panels ready-command`: the commands that Panels ships for command stages to call by name. */
import type { CommandResult, Invocation } from '../cli/contracts.ts';
import { ReviewCouldNotRun, run_external_review } from './external_review.ts';

export async function run_ready_command(inv: Invocation): Promise<CommandResult> {
  // One ready command so far: `external-review`.
  try {
    const review = await run_external_review(inv.values.agent as string, inv.environment);
    return { exit_code: 0, stdout: review, stderr: '' };
  } catch (error) {
    if (!(error instanceof ReviewCouldNotRun)) throw error;
    return { exit_code: 1, stdout: '', stderr: `The review could not run: ${error.message}\n` };
  }
}
