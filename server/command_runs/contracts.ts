/**
 * A command run: one shell command that machine code runs for a Ticket's step attempt. The home
 * sends the run through the machine's mailbox, and machine code reports how it ended through its
 * ordered outbox. Machine code reports facts. The home's one receiver decides what they mean.
 */
import type { TransactionSql } from '../core/database/contracts.ts';
import type {
  CommandRunCredentialRead,
  CommandRunCredentialValue,
  CommandRunEnded,
  CommandRunRequest,
  CommandRunStopRequest,
} from '../executor/wire.generated.ts';

export type {
  CommandRunCredentialRead,
  CommandRunCredentialValue,
  CommandRunEnded,
  CommandRunRequest,
  CommandRunStopRequest,
};

/** Each run leaves one folder here, under the Ticket's `artifacts/`. */
export const COMMAND_RUNS_DIRECTORY = 'command-runs';
/** The command finds its context file through this variable. */
export const COMMAND_CONTEXT_ENVIRONMENT = 'PANELS_COMMAND_CONTEXT';
/**
 * The read that `panels credential read` sends to its machine's gateway. Only a running command's
 * read of this path goes on to the home, and nothing else from a command does.
 */
export const COMMAND_RUN_CREDENTIAL_READ_PATH = '/api/command-runs/credential';
/** The result carries standard output up to this many bytes of JSON text. */
export const MAX_COMMAND_OUTPUT_BYTES = 256 * 1024;
/** The run record keeps standard output up to this size on disk. */
export const MAX_COMMAND_OUTPUT_FILE_BYTES = 16 * 1024 * 1024;
/** The run record keeps the last part of standard error, up to this size. */
export const COMMAND_LOG_TAIL_BYTES = 1024 * 1024;
/** The outbox orders each run's result on its own stream, apart from every conversation. */
export function command_run_stream(attempt_id: string): string {
  return `command-run-${attempt_id}`;
}
/** The served path of a run record, relative to the Ticket's `artifacts/`. */
export function command_run_record_path(attempt_id: string): string {
  return `${COMMAND_RUNS_DIRECTORY}/${attempt_id}`;
}
/** The home could not send a run to its machine. The machine has not run anything. */
export class CommandRunRefused extends Error {
  readonly reason: 'machine_unknown' | 'update_machine_code';
  constructor(reason: CommandRunRefused['reason'], message: string) {
    super(message);
    this.name = 'CommandRunRefused';
    this.reason = reason;
  }
}
/**
 * The home hands each run's result here once, by attempt id, inside the transaction that records
 * it, so the receiver's writes commit with the receipt. "Command stages in the core" supplies it.
 */
export type CommandRunReceiver = (tx: TransactionSql, result: CommandRunEnded) => void;
