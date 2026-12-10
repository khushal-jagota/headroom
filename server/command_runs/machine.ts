/**
 * Machine code runs one command for a Ticket's step attempt, under the Worker supervisor, and
 * reports how it ended through the ordered outbox. It prepares the Ticket workspace as a Worker
 * start does, so a Ticket with no Worker conversation still gets its worktree.
 *
 * The journal owes each run one result. A run that this process does not hold when the journal
 * replays its owed outputs belonged to an earlier process, so it reports "interrupted".
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, open, readFile, rename, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { observe_promise } from '../core/promise_observer.ts';
import { copy_environment } from '../core/environment.ts';
import { Deferred } from '../core/deferred.ts';
import type { FifoLock } from '../conversation/runtime/state.ts';
import { observe_shutdown } from '../conversation/shutdown.ts';
import { safe_component } from '../executor/files.ts';
import {
  EXECUTOR_CAPABILITY_ENV,
  EXECUTOR_CHILD_ID_ENV,
  EXECUTOR_ROOT_ENV,
} from '../executor/machine/configuration.ts';
import type { MachineOutputPublication } from '../executor/machine/runner/command_contracts.ts';
import { as_object } from '../executor/protocol.ts';
import { ticket_artifacts_folder, ticket_folder } from '../files/logic/ticket_folder.ts';
import { child_lifetime, spawn_owned_process } from '../lifecycle/owned_processes.ts';
import type { OwnedProcess } from '../lifecycle/owned_processes.ts';
import type { OwnedChildProcesses, StopOptions } from '../lifecycle/contracts.ts';
import type { WorkspaceOptions } from '../ticket_workspaces/contracts.ts';
import { prepare_workspace } from '../ticket_workspaces/filesystem.ts';
import { git } from '../ticket_workspaces/filesystem/shared.ts';
import { WorkerSupervisor } from '../worker_supervision/index.ts';
import type { WorkerSupervisionRuntime } from '../worker_supervision/index.ts';
import { RECORD_ROOT_ENV } from '../worker_supervision/config.ts';
import {
  COMMAND_CONTEXT_ENVIRONMENT,
  COMMAND_LOG_TAIL_BYTES,
  MAX_COMMAND_OUTPUT_BYTES,
  MAX_COMMAND_OUTPUT_FILE_BYTES,
  command_run_record_path,
  command_run_stream,
} from './contracts.ts';
import type { CommandRunEnded, CommandRunRequest, CommandRunStopRequest } from './contracts.ts';
import { RedactedStream, RunSecrets } from './redaction.ts';

/** Output still in the pipes after the command exits, for example from a child it left behind. */
const OUTPUT_DRAIN_SECONDS = 2;
const MAX_TIMER_MS = 2 ** 31 - 1;

export interface MachineCommandRunsOptions {
  readonly ticket_folders: string;
  /** The executor root, so the command's `panels` calls go through this machine's gateway. */
  readonly executor_root: string;
  /** Where the Worker supervisor keeps its process records. */
  readonly supervision_root: string;
  readonly mirror_root: string;
  readonly workspace_lock: FifoLock;
  readonly workspace_git: NonNullable<WorkspaceOptions['git_execution']>;
  readonly supervision: WorkerSupervisionRuntime;
  readonly child_processes: OwnedChildProcesses;
  readonly publication: MachineOutputPublication;
  /** Tells the journal that the run's result is in the outbox. */
  readonly mark_published: (command_id: string) => Promise<void>;
  readonly now_ms: () => number;
}
/** Who a `panels` call from a running command is. It is never an agent. */
export interface CommandRunIdentity {
  readonly ticket_id: string;
  readonly attempt_id: string;
}
interface LiveRun {
  readonly command_id: string;
  readonly request: CommandRunRequest;
  readonly run_id: string;
  readonly capability: string;
  /** The credential values that the command read, in memory only. */
  readonly secrets: RunSecrets;
  /** Why this process stopped the command, when it did. */
  halted: 'stopped' | 'timed_out' | 'sealed' | null;
  readonly halt: Deferred<void>;
  task: Promise<void> | null;
}
interface RunRecord {
  attempt_id: string;
  ticket_id: string;
  command_text: string;
  time_limit_seconds: number;
  started_at: string;
  ended_at: string | null;
  ending: CommandRunEnded['ending'] | null;
  exit_status: number | null;
  detail: string | null;
  head_at_start: string | null;
  head_at_end: string | null;
  checkout_changed: boolean;
  output_too_large: boolean;
}
function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
/** A time from a run record, which a command in the Ticket folder can damage. */
function recorded_time(text: string | null | undefined): number | null {
  const time = text == null ? NaN : Date.parse(text);
  return Number.isFinite(time) ? time : null;
}
function interrupted(
  request: CommandRunRequest,
  detail: string,
  started_at_ms: number | null,
  ended_at_ms: number,
): CommandRunEnded {
  return {
    attempt_id: request.attempt_id,
    ticket_id: request.ticket_id,
    ending: 'interrupted',
    exit_status: null,
    output: null,
    output_too_large: false,
    checkout_changed: false,
    run_record: command_run_record_path(safe_component(request.attempt_id)),
    detail,
    started_at_ms,
    ended_at_ms,
  };
}
async function write_atomically(path: string, text: string): Promise<void> {
  const temporary = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(temporary, text, { mode: 0o644 });
  await rename(temporary, path);
}
async function read_record(path: string): Promise<RunRecord | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as RunRecord;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
/**
 * The output that the result carries: all of it, or its first part when its JSON text is larger
 * than the limit. JSON escapes can make text longer than its bytes, so the part shrinks to fit.
 */
export function carried_output(text: string): { text: string; cut: boolean } {
  const fits = (part: string) =>
    Buffer.byteLength(JSON.stringify(part)) <= MAX_COMMAND_OUTPUT_BYTES;
  if (fits(text)) return { text, cut: false };
  let end = Math.min(text.length, MAX_COMMAND_OUTPUT_BYTES);
  while (!fits(text.slice(0, end))) end = Math.floor(end * 0.9);
  // A cut never splits a character that takes two code units.
  if (end > 0 && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end -= 1;
  return { text: text.slice(0, end), cut: true };
}
/** Standard output, kept whole up to a size limit. */
class OutputFile {
  bytes = 0;
  truncated = false;
  private writes: Promise<void> = Promise.resolve();
  private readonly handle: FileHandle;
  private constructor(handle: FileHandle) {
    this.handle = handle;
  }
  static async open(path: string): Promise<OutputFile> {
    return new OutputFile(await open(path, 'w', 0o644));
  }
  write(chunk: Buffer): void {
    this.writes = this.writes.then(async () => {
      const room = MAX_COMMAND_OUTPUT_FILE_BYTES - this.bytes;
      if (chunk.length > room) this.truncated = true;
      if (room <= 0) return;
      const part = chunk.subarray(0, room);
      await this.handle.write(part, 0, part.length, this.bytes);
      this.bytes += part.length;
    });
  }
  async close(): Promise<void> {
    try {
      await this.writes;
    } finally {
      await this.handle.close();
    }
  }
}
/** Standard error, of which the record keeps the last part. */
class LogTail {
  /** Bytes in the file, including the notice of removed bytes. */
  private bytes = 0;
  private notice_bytes = 0;
  private removed = 0;
  private writes: Promise<void> = Promise.resolve();
  private readonly handle: FileHandle;
  private constructor(handle: FileHandle) {
    this.handle = handle;
  }
  static async open(path: string): Promise<LogTail> {
    return new LogTail(await open(path, 'w+', 0o644));
  }
  write(chunk: Buffer): void {
    this.writes = this.writes.then(async () => {
      await this.handle.write(chunk, 0, chunk.length, this.bytes);
      this.bytes += chunk.length;
      if (this.bytes - this.notice_bytes > 2 * COMMAND_LOG_TAIL_BYTES) await this.trim();
    });
  }
  private async trim(): Promise<void> {
    const kept = Buffer.alloc(COMMAND_LOG_TAIL_BYTES);
    const { bytesRead } = await this.handle.read(
      kept,
      0,
      COMMAND_LOG_TAIL_BYTES,
      this.bytes - COMMAND_LOG_TAIL_BYTES,
    );
    this.removed += this.bytes - this.notice_bytes - bytesRead;
    const notice = Buffer.from(
      `[Panels kept the last part of this log. ${this.removed} earlier bytes were removed.]\n`,
    );
    await this.handle.truncate(0);
    await this.handle.write(notice, 0, notice.length, 0);
    await this.handle.write(kept, 0, bytesRead, notice.length);
    this.notice_bytes = notice.length;
    this.bytes = notice.length + bytesRead;
  }
  async close(): Promise<void> {
    try {
      await this.writes;
      if (this.bytes - this.notice_bytes > COMMAND_LOG_TAIL_BYTES) await this.trim();
    } finally {
      await this.handle.close();
    }
  }
}

export class MachineCommandRuns {
  private readonly options: MachineCommandRunsOptions;
  private readonly live = new Map<string, LiveRun>();
  private readonly tasks = new Set<Promise<void>>();
  private sealed = false;
  constructor(options: MachineCommandRunsOptions) {
    this.options = options;
  }
  /**
   * Takes the run before the journal says it owes a result, so a replay of owed outputs in this
   * process never reports a run that is about to start. Null means this process takes no run.
   */
  admit(command_id: string, request: CommandRunRequest): LiveRun | null {
    if (this.sealed || this.live.has(request.attempt_id)) return null;
    const run: LiveRun = {
      command_id,
      request,
      run_id: `command-run-${safe_component(request.attempt_id)}`,
      capability: randomBytes(32).toString('base64url'),
      secrets: new RunSecrets(),
      halted: null,
      halt: new Deferred<void>(),
      task: null,
    };
    this.live.set(request.attempt_id, run);
    return run;
  }
  /** Starts an admitted run once the journal owes its result. */
  begin(run: LiveRun): void {
    if (run.task !== null) return;
    if (this.sealed) run.halted ??= 'sealed';
    const task = this.execute(run).finally(() => {
      if (this.live.get(run.request.attempt_id) === run) this.live.delete(run.request.attempt_id);
      this.tasks.delete(task);
    });
    run.task = task;
    this.tasks.add(task);
  }
  /** Gives up an admitted run whose journal entry this process could not finish. */
  abandon(run: LiveRun): void {
    if (run.task === null && this.live.get(run.request.attempt_id) === run)
      this.live.delete(run.request.attempt_id);
  }
  stop(request: CommandRunStopRequest): void {
    const run = this.live.get(request.attempt_id);
    if (!run || run.request.ticket_id !== request.ticket_id) return;
    run.halted ??= 'stopped';
    run.halt.resolve();
  }
  /** Reports a run that the journal owes and this process does not hold. */
  async replay(
    command_id: string,
    request: CommandRunRequest,
    not_started = 'Machine code restarted before the command started.',
  ): Promise<void> {
    if (this.live.has(request.attempt_id)) return;
    const { record_folder } = this.locate(request);
    const record_file = join(record_folder, 'run.json');
    let ended: CommandRunEnded;
    try {
      const record = await read_record(record_file);
      if (record?.ending != null)
        ended = await this.recorded_result(request, record, record_folder);
      else {
        const now = this.options.now_ms();
        const detail =
          record === null ? not_started : 'Machine code restarted while the command ran.';
        ended = interrupted(request, detail, recorded_time(record?.started_at), now);
        if (record !== null)
          await write_atomically(
            record_file,
            JSON.stringify(
              { ...record, ended_at: new Date(now).toISOString(), ending: 'interrupted', detail },
              null,
              2,
            ) + '\n',
          );
      }
      as_object(ended, 'CommandRunEnded');
    } catch (error) {
      // A damaged record must not hold back this machine's other owed results.
      ended = interrupted(
        request,
        `The run record could not be read: ${message(error)}`,
        null,
        this.options.now_ms(),
      );
    }
    await this.publish(command_id, ended);
  }
  /** The identity of a `panels` call from a running command, or null when it is not one. */
  identify(child_id: string | null, capability: string | null): CommandRunIdentity | null {
    if (child_id === null || capability === null) return null;
    for (const run of this.live.values()) {
      if (run.run_id !== child_id) continue;
      const expected = Buffer.from(run.capability),
        supplied = Buffer.from(capability);
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;
      return { ticket_id: run.request.ticket_id, attempt_id: run.request.attempt_id };
    }
    return null;
  }
  /**
   * Keeps a credential value that a running command read, so the run's output and log show
   * `[redacted:NAME]` in its place from now on.
   */
  remember(attempt_id: string, name: string, value: string): void {
    this.live.get(attempt_id)?.secrets.add(name, value);
  }
  /** Runs that this process holds. */
  running(): number {
    return this.live.size;
  }
  /** Stops every command. Their results stay owed, so the next start reports them. */
  seal(): void {
    this.sealed = true;
    for (const run of this.live.values()) {
      run.halted ??= 'sealed';
      run.halt.resolve();
    }
  }
  stop_all(options: StopOptions): Promise<void> {
    this.seal();
    return observe_shutdown(
      this.settled(),
      options,
      'Command runs remain at the shutdown deadline.',
    );
  }
  async settled(): Promise<void> {
    while (this.tasks.size) await Promise.allSettled([...this.tasks]);
  }
  private locate(request: CommandRunRequest) {
    const folder = ticket_folder(this.options.ticket_folders, safe_component(request.ticket_id));
    const record_path = command_run_record_path(safe_component(request.attempt_id));
    return {
      folder,
      record_path,
      record_folder: join(ticket_artifacts_folder(folder), record_path),
    };
  }
  private async execute(run: LiveRun): Promise<void> {
    const { request } = run;
    const { folder, record_path, record_folder } = this.locate(request);
    const record_file = join(record_folder, 'run.json');
    const started_at_ms = this.options.now_ms();
    const record: RunRecord = {
      attempt_id: request.attempt_id,
      ticket_id: request.ticket_id,
      command_text: request.command_text,
      time_limit_seconds: request.time_limit_seconds,
      started_at: new Date(started_at_ms).toISOString(),
      ended_at: null,
      ending: null,
      exit_status: null,
      detail: null,
      head_at_start: null,
      head_at_end: null,
      checkout_changed: false,
      output_too_large: false,
    };
    let ended: CommandRunEnded;
    let sealed: boolean;
    try {
      await mkdir(record_folder, { recursive: true });
      if ((await read_record(record_file)) !== null)
        throw new Error('A run record for this attempt already exists.');
      await write_atomically(record_file, JSON.stringify(record, null, 2) + '\n');
      let halted_by: LiveRun['halted'];
      [ended, halted_by] = await this.run_process(run, folder, record_folder, record_path, record);
      sealed = halted_by === 'sealed';
    } catch (error) {
      ended = interrupted(
        request,
        `The command could not run: ${message(error)}`,
        started_at_ms,
        this.options.now_ms(),
      );
      sealed = run.halted === 'sealed';
    }
    // Machine code stopped the command because it is stopping. The journal still owes this
    // result, and the next start sends it. A command that ended first reports its own ending.
    if (sealed) return;
    record.ended_at = new Date(ended.ended_at_ms).toISOString();
    record.ending = ended.ending;
    record.exit_status = ended.exit_status;
    record.detail = ended.detail;
    record.checkout_changed = ended.checkout_changed;
    record.output_too_large = ended.output_too_large;
    try {
      await write_atomically(record_file, JSON.stringify(record, null, 2) + '\n');
    } catch (error) {
      console.warn(`Command run record was not saved attempt=${request.attempt_id}:`, error);
    }
    await this.publish(run.command_id, ended);
  }
  private async run_process(
    run: LiveRun,
    folder: string,
    record_folder: string,
    record_path: string,
    record: RunRecord,
  ): Promise<[CommandRunEnded, LiveRun['halted']]> {
    const { request } = run;
    // The same preparation as before a Worker starts, under the same workspace lock.
    const worktree = await this.options.workspace_lock.run(() =>
      prepare_workspace(
        folder,
        request.ticket_id,
        request.workspace_repository ?? { repository_url: null, default_branch: null },
        { git_execution: this.options.workspace_git, mirror_root: this.options.mirror_root },
      ),
    );
    const repository = request.workspace_repository?.repository_url != null;
    record.head_at_start = repository ? await this.head(worktree) : null;
    const artifacts = ticket_artifacts_folder(folder);
    const context_file = join(record_folder, 'context.json');
    // Only this machine knows its own paths, so it adds them to the home's context.
    await write_atomically(
      context_file,
      JSON.stringify(
        {
          ...request.context,
          ticket_id: request.ticket_id,
          attempt_id: request.attempt_id,
          worktree,
          artifacts,
          run_record: record_folder,
        },
        null,
        2,
      ) + '\n',
    );
    await write_atomically(join(record_folder, 'run.json'), JSON.stringify(record, null, 2) + '\n');
    const output_file = join(record_folder, 'output.md');
    const output = await OutputFile.open(output_file);
    const log = await LogTail.open(join(record_folder, 'log.txt'));
    // A credential value that the command read never reaches either file.
    const stdout = new RedactedStream(run.secrets, (chunk) => output.write(chunk)),
      stderr = new RedactedStream(run.secrets, (chunk) => log.write(chunk));
    let exit_status: number | null = null,
      signal: string | null = null,
      cleanup: string | null = null,
      // What ended the command, read when it ended. A later halt changes nothing.
      halted_by = run.halted;
    try {
      if (halted_by === null) {
        [exit_status, signal, cleanup, halted_by] = await this.supervise(
          run,
          worktree,
          this.environment(run, context_file),
          stdout,
          stderr,
        );
      }
    } finally {
      stdout.end();
      stderr.end();
      await Promise.allSettled([output.close(), log.close()]);
    }
    record.head_at_end = repository ? await this.head(worktree) : null;
    const checkout_changed =
      record.head_at_start !== null && record.head_at_start !== record.head_at_end;
    const carried = carried_output((await readFile(output_file)).toString('utf8'));
    const text = carried.text,
      too_large = output.truncated || carried.cut;
    const ending: CommandRunEnded['ending'] =
      halted_by === 'stopped' ? 'stopped' : halted_by === 'timed_out' ? 'timed_out' : 'exited';
    const details = [
      halted_by === 'timed_out'
        ? `The command ran past its time limit of ${request.time_limit_seconds} seconds.`
        : null,
      ending === 'exited' && exit_status === null && signal !== null
        ? `The command ended on signal ${signal}.`
        : null,
      too_large ? 'The output is too large to carry whole; the result holds its first part.' : null,
      cleanup,
    ].filter((line): line is string => line !== null);
    const ended: CommandRunEnded = {
      attempt_id: request.attempt_id,
      ticket_id: request.ticket_id,
      ending,
      exit_status: ending === 'exited' ? exit_status : null,
      output: text,
      output_too_large: too_large,
      checkout_changed,
      run_record: record_path,
      detail: details.length ? details.join(' ') : null,
      started_at_ms: Date.parse(record.started_at),
      ended_at_ms: this.options.now_ms(),
    };
    return [ended, halted_by];
  }
  /** Runs the process under its own custody record, keyed by the run and not by the Ticket. */
  private async supervise(
    run: LiveRun,
    worktree: string,
    environment: Record<string, string>,
    output: RedactedStream,
    log: RedactedStream,
  ): Promise<[number | null, string | null, string | null, LiveRun['halted']]> {
    // A Worker's record belongs to its Ticket, and a new record for the same Ticket stops the
    // old Worker. So the run's record names no Ticket and leaves the Worker alone.
    const supervisor = await WorkerSupervisor.create(environment, worktree, {
      runtime: this.options.supervision,
      conversation_id: run.run_id,
      worker_ticket_id: null,
    });
    let owned: OwnedProcess | null = null;
    let registration: Promise<void> = Promise.resolve();
    const stop = async (): Promise<string | null> => {
      const result = await supervisor.stop(async () => {
        await owned?.stop();
      });
      return result.complete ? null : `Process cleanup is not proven: ${result.reason}`;
    };
    try {
      owned = await spawn_owned_process(
        supervisor.argv(['/bin/sh', '-c', run.request.command_text]),
        {
          child_processes: this.options.child_processes,
          environment: supervisor.environment,
          working_directory: worktree,
          close_stdin: true,
          on_created: (created) => {
            owned = created;
            created.child.stdout.on('data', (chunk: Buffer) => output.write(chunk));
            created.child.stderr.on('data', (chunk: Buffer) => log.write(chunk));
            if (created.child.pid !== undefined)
              registration = supervisor.spawned(created.child.pid);
          },
        },
      );
      await registration;
      if (owned.child.pid === undefined) throw new Error('The command process has no PID.');
      await supervisor.started(owned.child.pid);
    } catch (error) {
      const cleanup = await stop().catch((failure: unknown) => message(failure));
      throw new Error(cleanup ? `${message(error)} ${cleanup}` : message(error));
    }
    const command = owned;
    // A timer holds at most about 24 days. A longer limit waits that long.
    const timer = setTimeout(
      () => {
        run.halted ??= 'timed_out';
        run.halt.resolve();
      },
      Math.min(run.request.time_limit_seconds * 1000, MAX_TIMER_MS),
    );
    let halted_by: LiveRun['halted'];
    try {
      await Promise.race([command.exited, run.halt.promise]);
    } finally {
      clearTimeout(timer);
      halted_by = run.halted;
    }
    if (halted_by === null)
      await observe_promise(child_lifetime(command.child).closed, OUTPUT_DRAIN_SECONDS * 1000);
    // Stops the command after a halt, and any process it left behind after an exit.
    const cleanup = await stop();
    return [command.child.exitCode, command.child.signalCode, cleanup, halted_by];
  }
  private environment(run: LiveRun, context_file: string): Record<string, string> {
    const environment = copy_environment(this.options.workspace_git.environment);
    // Machine code's own settings and every Worker identity stay out of the command.
    for (const name of Object.keys(environment))
      if (name.startsWith('PLAN_')) delete environment[name];
    environment[EXECUTOR_ROOT_ENV] = this.options.executor_root;
    environment[EXECUTOR_CHILD_ID_ENV] = run.run_id;
    environment[EXECUTOR_CAPABILITY_ENV] = run.capability;
    environment[RECORD_ROOT_ENV] = this.options.supervision_root;
    environment[COMMAND_CONTEXT_ENVIRONMENT] = context_file;
    return environment;
  }
  private async head(worktree: string): Promise<string | null> {
    try {
      const result = await git(worktree, ['rev-parse', 'HEAD'], {
        git_execution: this.options.workspace_git,
      });
      return result.returncode === 0 ? result.stdout.trim() : null;
    } catch {
      return null;
    }
  }
  /** Rebuilds a result that an earlier process recorded but may not have sent. */
  private async recorded_result(
    request: CommandRunRequest,
    record: RunRecord,
    record_folder: string,
  ): Promise<CommandRunEnded> {
    let output: string | null = null;
    let too_large = record.output_too_large;
    if (record.ending === 'exited') {
      try {
        const carried = carried_output(
          (await readFile(join(record_folder, 'output.md'))).toString('utf8'),
        );
        output = carried.text;
        too_large ||= carried.cut;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    return {
      attempt_id: request.attempt_id,
      ticket_id: request.ticket_id,
      ending: record.ending!,
      exit_status: record.exit_status,
      output,
      output_too_large: too_large,
      checkout_changed: record.checkout_changed,
      run_record: command_run_record_path(safe_component(request.attempt_id)),
      detail: record.detail,
      started_at_ms: recorded_time(record.started_at),
      ended_at_ms: recorded_time(record.ended_at) ?? this.options.now_ms(),
    };
  }
  private async publish(command_id: string, ended: CommandRunEnded): Promise<void> {
    await this.options.publication.add(
      {
        conversation_id: command_run_stream(safe_component(ended.attempt_id)),
        kind: 'command_run_ended',
        payload: as_object(ended, 'CommandRunEnded'),
        submission_id: `command_run_ended_${safe_component(ended.attempt_id)}`,
      },
      { owner: { kind: 'ticket', id: ended.ticket_id } },
    );
    await this.options.mark_published(command_id);
  }
}
