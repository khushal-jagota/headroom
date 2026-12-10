/**
 * Real processes on this host: a run prepares the Ticket workspace, runs under the Worker
 * supervisor, keeps a run record, and reports one result. A run never stops the Ticket's Worker.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { FifoLock } from '../conversation/runtime/state.ts';
import type { MachineOutputEntry } from '../executor/machine/runner/command_contracts.ts';
import {
  ChildProcesses,
  OneShotChildren,
  spawn_owned_process,
} from '../lifecycle/owned_processes.ts';
import type { OwnedProcess } from '../lifecycle/owned_processes.ts';
import { git } from '../ticket_workspaces/filesystem/shared.ts';
import { uncontained_worker_supervision } from '../drivers/testing/uncontained_supervision.ts';
import type { WorkerSupervisionRuntime } from '../worker_supervision/index.ts';
import { WorkerSupervisor } from '../worker_supervision/index.ts';
import { RECORD_ROOT_ENV } from '../worker_supervision/config.ts';
import * as records from '../worker_supervision/records.ts';
import { AgentGateway } from '../executor/machine/ipc/gateway.ts';
import type { GatewayOptions } from '../executor/machine/ipc/contracts.ts';
import type { CommandRunCredentialRead, CommandRunEnded, CommandRunRequest } from './contracts.ts';
import { MAX_COMMAND_OUTPUT_BYTES } from './contracts.ts';
import { carried_output, MachineCommandRuns } from './machine.ts';

const ticket = 't_cmdrun01';
let root: string;
let processes: ChildProcesses;
let children: OneShotChildren;
let runtime: WorkerSupervisionRuntime;
/** Real processes, git and supervision are slower on a shared CI runner. */
const TIMEOUT_MS = 60_000;
let published: { entry: MachineOutputEntry; owner: unknown }[];
let marked: string[];
let runs: MachineCommandRuns;
const environment = (): Record<string, string> => {
  const copy: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env))
    if (value !== undefined) copy[name] = value;
  // A secret that machine code holds must not reach the command.
  copy.PLAN_DB_PATH = join(root, 'secret.sqlite3');
  return copy;
};
function make_runs(): MachineCommandRuns {
  return new MachineCommandRuns({
    ticket_folders: join(root, 'tickets'),
    executor_root: join(root, 'executor'),
    supervision_root: join(root, 'supervision'),
    mirror_root: join(root, 'mirrors'),
    workspace_lock: new FifoLock(),
    workspace_git: { children, environment: environment() },
    supervision: runtime,
    child_processes: processes,
    publication: {
      add: async (entry, options) => {
        published.push({ entry, owner: options?.owner });
      },
    },
    mark_published: async (command_id) => {
      marked.push(command_id);
    },
    now_ms: () => Date.now(),
  });
}
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'panels-command-runs-')));
  mkdirSync(join(root, 'supervision'), { mode: 0o700 });
  processes = new ChildProcesses();
  children = new OneShotChildren(processes);
  // Containment needs cgroup delegation, which a CI runner lacks. Custody is the same without it.
  runtime = uncontained_worker_supervision(children);
  published = [];
  marked = [];
  runs = make_runs();
});
afterEach(async () => {
  await runs.stop_all({ deadline: performance.now() / 1000 + 10 });
  await runtime.close();
  children.seal();
  processes.seal();
  await children.settled();
  await processes.settled();
  rmSync(root, { recursive: true, force: true });
}, TIMEOUT_MS);
async function run_git(cwd: string, args: string[]): Promise<string> {
  const result = await git(cwd, args, { git_execution: { children, environment: process.env } });
  expect(result.returncode, result.stderr).toBe(0);
  return result.stdout.trim();
}
/** A bare origin with one commit on main. */
async function origin(): Promise<string> {
  const remote = join(root, 'origin.git'),
    project = join(root, 'project');
  mkdirSync(remote);
  mkdirSync(project);
  await run_git(remote, ['init', '--bare', '-b', 'main']);
  await run_git(project, ['init', '-b', 'main']);
  await run_git(project, ['config', 'user.email', 'proof@example.test']);
  await run_git(project, ['config', 'user.name', 'Synthetic proof']);
  await run_git(project, ['commit', '--allow-empty', '-m', 'first']);
  await run_git(project, ['remote', 'add', 'origin', remote]);
  await run_git(project, ['push', 'origin', 'main']);
  return remote;
}
function request(attempt_id: string, command_text: string, extra: Partial<CommandRunRequest> = {}) {
  return {
    attempt_id,
    ticket_id: ticket,
    command_text,
    time_limit_seconds: 30,
    context: { stage: 'build', answers: { colour: 'blue' } },
    workspace_repository: null,
    ...extra,
  } satisfies CommandRunRequest;
}
async function ended(attempt_id: string): Promise<CommandRunEnded> {
  await runs.settled();
  const entry = published.find(
    (item) => item.entry.submission_id === `command_run_ended_${attempt_id}`,
  );
  expect(entry, `no result for ${attempt_id}`).toBeDefined();
  return entry!.entry.payload as unknown as CommandRunEnded;
}
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// Risk: a run shares its Ticket with a Worker. Supervisor records are keyed by Ticket for Workers,
// so a run keyed the same way would stop the Worker.
test(
  'a run on a Ticket with a live Worker reports facts and leaves the Worker running',
  async () => {
    const remote = await origin();
    const worker_env = { ...environment(), [RECORD_ROOT_ENV]: join(root, 'supervision') };
    const folder = join(root, 'tickets', ticket);
    mkdirSync(folder, { recursive: true });
    const worker = await WorkerSupervisor.create(worker_env, folder, {
      runtime,
      conversation_id: 'worker-conversation',
      worker_ticket_id: ticket,
    });
    let worker_process: OwnedProcess | null = null;
    let registration: Promise<void> = Promise.resolve();
    worker_process = await spawn_owned_process(worker.argv(['sleep', '60']), {
      child_processes: processes,
      environment: worker.environment,
      working_directory: folder,
      close_stdin: true,
      on_created: (created) => {
        if (created.child.pid !== undefined) registration = worker.spawned(created.child.pid);
      },
    });
    await registration;
    const worker_pid = worker_process.child.pid!;
    await worker.started(worker_pid);

    const script = [
      'echo "# Done"',
      'echo "a warning" >&2',
      'printf "%s\\n" "$PANELS_COMMAND_CONTEXT" > "$TMPDIR_PROOF/context-path"',
      'env > "$TMPDIR_PROOF/env"',
      'git -c user.email=a@b.test -c user.name=Proof commit -q --allow-empty -m moved',
      'exit 3',
    ].join('\n');
    mkdirSync(join(root, 'proof'));
    const run = runs.admit(
      'cmd-1',
      request('a_one', `TMPDIR_PROOF=${join(root, 'proof')}\n${script}`, {
        workspace_repository: { repository_url: remote, default_branch: 'main' },
      }),
    )!;
    expect(runs.admit('cmd-1', request('a_one', 'true'))).toBeNull();
    runs.begin(run);
    const result = await ended('a_one');

    expect(result).toMatchObject({
      attempt_id: 'a_one',
      ticket_id: ticket,
      ending: 'exited',
      exit_status: 3,
      output: '# Done\n',
      output_too_large: false,
      checkout_changed: true,
      run_record: 'command-runs/a_one',
      detail: null,
    });
    expect(published).toHaveLength(1);
    expect(published[0]!.entry).toMatchObject({
      conversation_id: 'command-run-a_one',
      kind: 'command_run_ended',
    });
    expect(published[0]!.owner).toEqual({ kind: 'ticket', id: ticket });
    expect(marked).toEqual(['cmd-1']);

    const record_folder = join(folder, 'artifacts', 'command-runs', 'a_one');
    const record = JSON.parse(readFileSync(join(record_folder, 'run.json'), 'utf8'));
    expect(record).toMatchObject({
      command_text: expect.stringContaining('exit 3'),
      ending: 'exited',
      exit_status: 3,
      checkout_changed: true,
    });
    expect(record.head_at_start).toMatch(/^[0-9a-f]{40}$/);
    expect(record.head_at_end).not.toBe(record.head_at_start);
    expect(readFileSync(join(record_folder, 'output.md'), 'utf8')).toBe('# Done\n');
    expect(readFileSync(join(record_folder, 'log.txt'), 'utf8')).toBe('a warning\n');
    const context_path = readFileSync(join(root, 'proof', 'context-path'), 'utf8').trim();
    expect(context_path).toBe(join(record_folder, 'context.json'));
    expect(JSON.parse(readFileSync(context_path, 'utf8'))).toEqual({
      stage: 'build',
      answers: { colour: 'blue' },
      ticket_id: ticket,
      attempt_id: 'a_one',
      worktree: join(folder, 'worktree'),
      artifacts: join(folder, 'artifacts'),
      run_record: record_folder,
    });
    const command_env = readFileSync(join(root, 'proof', 'env'), 'utf8');
    expect(command_env).toContain('PLAN_EXECUTOR_CHILD_ID=command-run-a_one\n');
    expect(command_env).not.toContain('PLAN_DB_PATH');
    expect(command_env).not.toContain('PLAN_TICKET_ID');

    // The Worker's process and its record are untouched.
    expect(alive(worker_pid)).toBe(true);
    const worker_record = await records.read(worker.path);
    expect(worker_record).toMatchObject({
      ticket_id: ticket,
      conversation_id: 'worker-conversation',
    });
    expect(worker_record.state).not.toBe('complete');
    expect(worker_record.processes.map((item) => item.pid)).toContain(worker_pid);
    await worker.stop(async () => {
      await worker_process?.stop();
    });
  },
  TIMEOUT_MS,
);

// Risk: a command that runs too long or is stopped must end, and say why, without an exit status.
test(
  'a time limit, a stop and the command identity',
  async () => {
    const slow = runs.admit('cmd-slow', request('a_slow', 'sleep 30', { time_limit_seconds: 1 }))!;
    const stopped = runs.admit('cmd-stop', request('a_stop', 'sleep 30'))!;
    runs.begin(slow);
    runs.begin(stopped);
    expect(runs.identify(stopped.run_id, stopped.capability)).toEqual({
      ticket_id: ticket,
      attempt_id: 'a_stop',
    });
    expect(runs.identify(stopped.run_id, slow.capability)).toBeNull();
    expect(runs.identify('someone-else', stopped.capability)).toBeNull();
    // Wait until the stopped command is running before the stop.
    const started = join(
      root,
      'tickets',
      ticket,
      'artifacts',
      'command-runs',
      'a_stop',
      'output.md',
    );
    while (!existsSync(started)) await new Promise((resolve) => setTimeout(resolve, 20));
    runs.stop({ attempt_id: 'a_stop', ticket_id: 'another-ticket' });
    runs.stop({ attempt_id: 'a_stop', ticket_id: ticket });
    expect(await ended('a_slow')).toMatchObject({
      ending: 'timed_out',
      exit_status: null,
      detail: 'The command ran past its time limit of 1 seconds.',
    });
    expect(await ended('a_stop')).toMatchObject({ ending: 'stopped', exit_status: null });
    expect(runs.identify(stopped.run_id, stopped.capability)).toBeNull();
  },
  TIMEOUT_MS,
);

// Risk: the journal owes a result for a run that machine code lost in a restart.
test(
  'a replay reports a lost run as interrupted, and a finished run with its recorded result',
  async () => {
    await runs.replay('cmd-lost', request('a_lost', 'true'));
    expect(await ended('a_lost')).toMatchObject({
      ending: 'interrupted',
      detail: 'Machine code restarted before the command started.',
      started_at_ms: null,
    });
    const run = runs.admit('cmd-done', request('a_done', 'echo kept'))!;
    runs.begin(run);
    const first = await ended('a_done');
    published = [];
    // A new process finds the record of the finished run and sends the same facts again.
    const after_restart = make_runs();
    await after_restart.replay('cmd-done', request('a_done', 'echo kept'));
    expect(await ended('a_done')).toEqual(first);
    expect(first.output).toBe('kept\n');
    // A command can damage its own record. The replay still reports, so other results are not held.
    const damaged = join(root, 'tickets', ticket, 'artifacts', 'command-runs', 'a_damaged');
    mkdirSync(damaged, { recursive: true });
    writeFileSync(join(damaged, 'run.json'), '{"ending":');
    await after_restart.replay('cmd-damaged', request('a_damaged', 'true'));
    expect(await ended('a_damaged')).toMatchObject({
      ending: 'interrupted',
      detail: expect.stringMatching(/^The run record could not be read: /),
    });
  },
  TIMEOUT_MS,
);

// Risk: a command prints a key that it read, and its output becomes a proposal body. Only a
// real command, the real CLI and the real gateway prove that the value reaches the command and
// nothing that machine code writes or sends. The home is a stand-in: its checks have their own
// case in `tests/ticket_behavior/command_runs.test.ts`.
test(
  'a command reads a declared key through the CLI, and its run record shows it redacted',
  async () => {
    const value = 'sk-synthetic-7f3a9c2e';
    const reads: CommandRunCredentialRead[] = [];
    const gateway = new AgentGateway({
      runner: {
        admission_stopped: false,
        authenticate: () => {
          throw new Error('A command run never authenticates as an agent.');
        },
        command_runs: runs,
      } as unknown as GatewayOptions['runner'],
      outbox: {} as GatewayOptions['outbox'],
      presence: {} as GatewayOptions['presence'],
      client: {
        read: async () => {
          throw new Error('A command run never reads as an agent.');
        },
        command_run_credential: async (read) => {
          reads.push(read);
          return value;
        },
      },
      request_exit() {},
      async settle_catalogs() {},
      on_failure(error) {
        throw error;
      },
    });
    await gateway.start(join(root, 'executor', 'run', 'executor.sock'));
    try {
      const cli = `"${process.execPath}" "${join(import.meta.dirname, '../cli/main.ts')}"`;
      // The command compares with a file, so its own text never holds the value.
      const expected = join(root, 'expected-key');
      writeFileSync(expected, value);
      const script = [
        `KEY="$(${cli} credential read reviewer_api)" || exit 9`,
        `[ "$KEY" = "$(cat '${expected}')" ] && echo "the key arrived"`,
        'echo "body: $KEY"',
        'echo "log: $KEY" >&2',
        `${cli} ticket list`,
        'exit 0',
      ].join('\n');
      const run = runs.admit('cmd-key', request('a_key', script))!;
      runs.begin(run);
      const result = await ended('a_key');

      expect(reads).toEqual([
        { attempt_id: 'a_key', ticket_id: ticket, name: 'reviewer_api', field: null },
      ]);
      expect(result).toMatchObject({
        ending: 'exited',
        exit_status: 0,
        output: 'the key arrived\nbody: [redacted:reviewer_api]\n',
      });
      const record_folder = join(root, 'tickets', ticket, 'artifacts', 'command-runs', 'a_key');
      const log = readFileSync(join(record_folder, 'log.txt'), 'utf8');
      expect(log).toContain('log: [redacted:reviewer_api]\n');
      // Any other Panels request from the command is refused by name.
      expect(log).toContain(
        `A command run can only read its declared credentials (Ticket ${ticket}, attempt a_key).`,
      );
      for (const name of ['output.md', 'log.txt', 'run.json', 'context.json'])
        expect(readFileSync(join(record_folder, name), 'utf8')).not.toContain(value);
      expect(JSON.stringify(published)).not.toContain(value);
    } finally {
      await gateway.stop({ deadline: performance.now() / 1000 + 5 });
    }
  },
  TIMEOUT_MS,
);

// Risk: an output too large to carry reaches the home empty, or over the result's limit, so its
// stage cannot file the first part. JSON escapes make text longer than its bytes, and a cut can
// fall inside a character that takes two code units.
test('an output too large to carry keeps its first part, within the limit', () => {
  expect(carried_output('All checks pass.\n')).toEqual({ text: 'All checks pass.\n', cut: false });
  const quotes = carried_output('"'.repeat(MAX_COMMAND_OUTPUT_BYTES));
  expect(quotes.cut).toBe(true);
  expect(quotes.text.length).toBeGreaterThan(MAX_COMMAND_OUTPUT_BYTES / 4);
  expect(Buffer.byteLength(JSON.stringify(quotes.text))).toBeLessThanOrEqual(
    MAX_COMMAND_OUTPUT_BYTES,
  );
  const emoji = carried_output('😀'.repeat(MAX_COMMAND_OUTPUT_BYTES));
  expect(emoji.cut).toBe(true);
  expect(emoji.text).toBe('😀'.repeat(emoji.text.length / 2));
});
