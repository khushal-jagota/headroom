/**
 * What a command run's ending means for its stage. Pure. Machine code reports facts: how the run
 * ended, its exit status and its output. This rule turns them into one of three results.
 *
 * - Passed: exit 0. The output becomes the stage's proposal. A command with no output passes too,
 *   and an output too large to carry passes with its first part. Both bodies name the run record.
 * - Failed: the command ran and said no, or ran past its time limit. The stage stops.
 * - Interrupted: the command could not start or lost its process. A stage that is safe to rerun
 *   resumes under the core's recovery rule. Any other stage fails, so nothing acts twice.
 *
 * Panels stops a run only after its attempt moved on, so a stop that reaches a running attempt
 * is a fail too.
 */
import {
  MAX_COMMAND_OUTPUT_FILE_BYTES,
  type CommandRunEnded,
} from '../../../command_runs/contracts.ts';
import type { CommandStageDeclaration } from '../../../worker_types/contracts.ts';

export type CommandResult =
  | { readonly kind: 'passed'; readonly body: string }
  | { readonly kind: 'failed'; readonly reason: string }
  | { readonly kind: 'interrupted'; readonly reason: string };

export function judge_command_run(
  result: Pick<
    CommandRunEnded,
    'ending' | 'exit_status' | 'output' | 'output_too_large' | 'detail'
  >,
  command: CommandStageDeclaration,
  record_link: string,
): CommandResult {
  switch (result.ending) {
    case 'stopped':
      return { kind: 'failed', reason: 'the command was stopped' };
    case 'timed_out':
      return {
        kind: 'failed',
        reason: `the command ran past its time limit of ${command.time_limit_seconds} seconds`,
      };
    case 'interrupted': {
      const reason = result.detail
        ? `the command was interrupted: ${result.detail}`
        : 'the command was interrupted';
      return command.safe_to_rerun ? { kind: 'interrupted', reason } : { kind: 'failed', reason };
    }
    case 'exited':
      if (result.exit_status !== 0)
        return { kind: 'failed', reason: `the command exited with status ${result.exit_status}` };
      if (result.output_too_large) {
        const head = result.output?.trimEnd();
        return {
          kind: 'passed',
          body: `${head ? `${head}\n\n` : ''}*The output was cut here. The run record keeps the rest, up to ${MAX_COMMAND_OUTPUT_FILE_BYTES / 1024 / 1024} MB: ${record_link}*\n`,
        };
      }
      if (!result.output?.trim())
        return {
          kind: 'passed',
          body: `The command exited 0 with no output. Run record: ${record_link}\n`,
        };
      return { kind: 'passed', body: result.output };
  }
}

/** The served link to a run record's file, for a person who reads a reason. */
export function run_record_link(ticket_id: string, run_record: string): string {
  return `/files/tickets/${ticket_id}/artifacts/${run_record}/run.json`;
}
