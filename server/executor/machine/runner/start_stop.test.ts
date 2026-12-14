/** New gap: one native start command must own bounded retries and exact failed-child cleanup.
 * Reuse the synthetic native options; no provider, command journal, or listener starts.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { setTimeout as pause } from 'node:timers/promises';
import {
  BackendInitializationTimeout,
  BackendSpawnFailed,
} from '../../../conversation/backends/contracts.ts';
import { git } from '../../../ticket_workspaces/filesystem/shared.ts';
import { cleanup_local_workspaces } from '../../../ticket_workspaces/filesystem.ts';
import { RETENTION_SECONDS } from '../../../ticket_workspaces/contracts.ts';
import { Deferred } from '../../../core/deferred.ts';
import { ChildProcesses } from '../../../lifecycle/owned_processes.ts';
import {
  prune_ticket_scratch,
  snapshot_ticket_scratch,
  WorkerScratch,
} from '../../../conversation/worker_scratch.ts';
import { ExecutorPaths } from '../configuration.ts';
import { HOME_MACHINE_ID } from '../../../execution_identity.ts';
import { launch_server_folders } from '../server_folders.ts';
import { native_fixture_options } from '../testing/runner_fixture.ts';
import { MachineNativeChildren } from './start_stop.ts';
import { localize_start } from './localization.ts';
import { agent_home_text } from '../../../agent_homes/agent_home.ts';
import type { StartRun } from '../../wire.generated.ts';
import { worker_ticket_id } from '../../../worker_supervision/logic/worker_launch.ts';

vi.mock('node:timers/promises', async (original) => ({
  ...(await original<typeof import('node:timers/promises')>()),
  setTimeout: vi.fn(async () => undefined),
}));

test('initialization retries wait for exact cleanup, stay bounded and exclude other failures', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mac-start-retry-'));
  const reference = {
    executor_incarnation: 'inc',
    child_id: 'child',
    conversation_id: 'conversation',
  };
  const input: StartRun = {
    canonical_skill_snapshot: { required_skill_names: [], sources: [] },
    resolved_start: {
      conversation_id: reference.conversation_id,
      backend_key: 'claude',
      model: 'haiku',
      reasoning_effort: null,
      access: 'full',
      workspace_folder: root,
      workspace_path_policy: 'absolute',
      role_materials: {
        role_text: '',
        identity_environment_variables: [['PLAN_TICKET_ID', 't_one']],
      },
    },
    vendor_session_cursor: 'retained-session',
  };
  const unexpected = async (): Promise<never> => {
    throw new Error('No prompt belongs to native start');
  };
  try {
    for (const mode of ['recover', 'exhaust', 'other'] as const) {
      vi.mocked(pause).mockClear();
      const events: string[] = [];
      const setup_reports: string[] = [];
      let attempts = 0;
      const cleanup_started = new Deferred<void>();
      const cleanup_release = new Deferred<void>();
      const owner = new MachineNativeChildren({
        ...native_fixture_options({
          paths: new ExecutorPaths(join(root, mode)),
          workspace_home: root,
          native_skill_home: () => ({ path: root, skills_directory: 'skills' }),
          snapshot_directory: root,
          on_failure: (error) => {
            throw error;
          },
          factory: () => () => {
            const attempt = ++attempts;
            return {
              stop_outside_lock: false,
              withdraw_delivery: unexpected,
              detach: unexpected,
              write_prompt: unexpected,
              steer: unexpected,
              cancel_running_turn: unexpected,
              answer_permission_ask: unexpected,
              answer_user_input: unexpected,
              async check_resume(resolved, cursor) {
                expect(resolved.workspace_folder).toBe(root);
                expect(cursor).toBe('retained-session');
                events.push('checked');
              },
              async start(_resolved, options) {
                expect(options.vendor_session_cursor).toBe('retained-session');
                events.push(`start${attempt}`);
                if (mode === 'other') throw new BackendSpawnFailed('ordinary startup failure');
                if (mode === 'exhaust' || attempt < 3)
                  throw new BackendInitializationTimeout('initialize');
              },
              async stop() {
                events.push(`stop${attempt}`);
                if (attempt === 1) {
                  cleanup_started.resolve();
                  await cleanup_release.promise;
                }
              },
            };
          },
        }),
        event_sink: () => ({ async report() {} }),
        // Every attempt declares its setup steps to the home server, in order.
        async report_worker_setup(child, step) {
          expect(child).toEqual(reference);
          setup_reports.push(step);
        },
      });
      const starting = owner.start(reference, input, () => {});
      const outcome = starting.then(
        () => null,
        (error) => error,
      );
      await cleanup_started.promise;
      expect(attempts).toBe(1);
      expect(vi.mocked(pause)).not.toHaveBeenCalled();
      cleanup_release.resolve();
      const error = await outcome;
      if (mode === 'recover') expect(error).toBeNull();
      else
        expect(error).toBeInstanceOf(
          mode === 'other' ? BackendSpawnFailed : BackendInitializationTimeout,
        );
      expect(attempts).toBe(mode === 'other' ? 1 : 3);
      expect(setup_reports).toEqual(
        Array.from({ length: attempts }, () => ['preparing_workspace', 'starting_worker']).flat(),
      );
      expect(vi.mocked(pause).mock.calls.map((call) => call[0])).toEqual(
        mode === 'other' ? [] : [5000, 5000],
      );
      expect(events.slice(0, 6)).toEqual(
        mode === 'other'
          ? ['checked', 'start1', 'stop1']
          : ['checked', 'start1', 'stop1', 'checked', 'start2', 'stop2'],
      );
      await owner.stop({ deadline: performance.now() / 1000 + 2 });
      await owner.settled();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// Gap: on 22 Nov a scratch folder that another process kept writing failed a Worker stop, and
// the runner faulted and stopped every Mac Worker. Reuse the synthetic native options; the
// fixture backend stops through a real WorkerScratch whose folder cannot be deleted.
test('a Worker stop whose scratch folder cannot be deleted does not fault the Mac runner', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mac-busy-scratch-'));
  const processes = new ChildProcesses();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const failures: Error[] = [];
  const reference = { executor_incarnation: 'inc', child_id: 'child', conversation_id: 'c' };
  const scratch = await WorkerScratch.create(
    { PLAN_TICKET_ID: 't_one' },
    { home: root, processes },
  );
  const locked = join(scratch.directory, 'build');
  await mkdir(locked);
  await writeFile(join(locked, 'output.log'), 'busy');
  await chmod(locked, 0o500);
  const unexpected = async (): Promise<never> => {
    throw new Error('No prompt belongs to this stop');
  };
  try {
    const owner = new MachineNativeChildren({
      ...native_fixture_options({
        paths: new ExecutorPaths(join(root, 'executor')),
        workspace_home: root,
        native_skill_home: () => ({ path: root, skills_directory: 'skills' }),
        snapshot_directory: root,
        on_failure: (error) => failures.push(error),
        factory: () => () => ({
          stop_outside_lock: false,
          withdraw_delivery: unexpected,
          detach: unexpected,
          write_prompt: unexpected,
          steer: unexpected,
          cancel_running_turn: unexpected,
          answer_permission_ask: unexpected,
          answer_user_input: unexpected,
          async start() {},
          stop: () => scratch.close(),
        }),
      }),
      event_sink: () => ({ async report() {} }),
      async report_worker_setup() {},
    });
    await owner.start(
      reference,
      {
        canonical_skill_snapshot: { required_skill_names: [], sources: [] },
        resolved_start: {
          conversation_id: reference.conversation_id,
          backend_key: 'claude',
          model: 'haiku',
          reasoning_effort: null,
          access: 'full',
          workspace_folder: root,
          workspace_path_policy: 'absolute',
          role_materials: {
            role_text: '',
            identity_environment_variables: [['PLAN_TICKET_ID', 't_one']],
          },
        },
      },
      () => {},
    );
    await owner.stop_child(reference, () => {});
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('Worker scratch folder stays in place'),
    );
    await owner.stop({ deadline: performance.now() / 1000 + 2 });
    await owner.settled();
    expect(failures).toEqual([]);
  } finally {
    await chmod(locked, 0o700);
    warn.mockRestore();
    processes.seal();
    await processes.settled();
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);

// Gap: native retry coverage uses an unmanaged folder and does not prove managed launch localization.
// Reuse the synthetic native options without a provider, listener, or Git child.
test('managed Mac launch starts in the Ticket folder and names its prepared checkout', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mac-ticket-launch-'));
  try {
    const paths = new ExecutorPaths(root);
    const reference = {
      executor_incarnation: 'inc',
      child_id: 'child',
      conversation_id: 'conversation',
    };
    const options = native_fixture_options({
      paths,
      workspace_home: root,
      native_skill_home: () => ({ path: root, skills_directory: 'skills' }),
      snapshot_directory: root,
      factory: () => () => {
        throw new Error('No native process belongs to localization');
      },
      on_failure: (error) => {
        throw error;
      },
    });
    const localized = await localize_start(
      {
        canonical_skill_snapshot: { required_skill_names: [], sources: [] },
        resolved_start: {
          conversation_id: reference.conversation_id,
          backend_key: 'codex',
          model: 'test',
          reasoning_effort: null,
          access: 'full',
          workspace_folder: '/',
          workspace_path_policy: 'executor_default',
          role_materials: {
            role_text: '',
            identity_environment_variables: [
              ['PLAN_TICKET_ID', 't_one'],
              ['PLAN_TICKET_WORKSPACE_MANAGED', '1'],
            ],
          },
        },
      },
      reference,
      'capability',
      root,
      { ...options, event_sink: () => ({ async report() {} }) },
    );
    const folder = join(paths.ticket_folders, 't_one');
    expect(localized.workspace_folder).toBe(folder);
    expect((await stat(join(folder, 'worktree'))).isDirectory()).toBe(true);
    expect(localized.role_materials!.role_text).toContain(
      `Use the supplied worktree at ${join(folder, 'worktree')}.`,
    );
    expect(localized.role_materials!.role_text).toContain(
      `Write reviewable artifacts and evidence under ${join(folder, 'artifacts')}, ` +
        'and link them as /files/tickets/t_one/artifacts/<relative-path>.',
    );
    expect(
      new Map(localized.role_materials!.identity_environment_variables).get(
        'PLAN_TICKET_ARTIFACTS_DIR',
      ),
    ).toBe(join(folder, 'artifacts'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// Gap: project-less localization never proves remote repository cloning or refusal when repository metadata is missing.
// Reuse the local runner and Git remote to check that both cleanup stages allow the
// same managed start to rebuild its checkout and leave backend stores outside cleanup.
test('managed remote launch restores its checkout after cleanup and requires Project repository metadata', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mac-ticket-repo-'));
  const children = new ChildProcesses();
  try {
    const remote = join(root, 'origin.git');
    const source = join(root, 'source');
    mkdirSync(remote);
    mkdirSync(source);
    for (const [cwd, args] of [
      [remote, ['init', '--bare']],
      [remote, ['symbolic-ref', 'HEAD', 'refs/heads/main']],
      [source, ['init', '-b', 'main']],
      [source, ['config', 'user.email', 'proof@example.test']],
      [source, ['config', 'user.name', 'Synthetic proof']],
    ] as const) {
      const result = await git(cwd, [...args]);
      expect(result.returncode, result.stderr).toBe(0);
    }
    writeFileSync(join(source, 'README.md'), 'hello\n');
    for (const args of [
      ['add', '.'],
      ['commit', '-m', 'init'],
      ['remote', 'add', 'origin', remote],
      ['push', 'origin', 'main'],
    ]) {
      const result = await git(source, args);
      expect(result.returncode, result.stderr).toBe(0);
    }
    const paths = new ExecutorPaths(join(root, 'exec'));
    const reference = {
      executor_incarnation: 'inc',
      child_id: 'child',
      conversation_id: 'conversation',
    };
    const options = {
      ...native_fixture_options({
        paths,
        workspace_home: root,
        native_skill_home: () => ({ path: root, skills_directory: 'skills' }),
        snapshot_directory: root,
        factory: () => () => {
          throw new Error('No native process belongs to localization');
        },
        on_failure: (error) => {
          throw error;
        },
      }),
      workspace_git: {
        children: {
          signal: new AbortController().signal,
          spawn: children.spawn.bind(children),
          seal: children.seal.bind(children),
          settled: children.settled.bind(children),
        },
        environment: process.env,
      },
      event_sink: () => ({ async report() {} }),
    };
    const missing_repo_start: StartRun = {
      canonical_skill_snapshot: { required_skill_names: [], sources: [] },
      resolved_start: {
        conversation_id: reference.conversation_id,
        backend_key: 'codex',
        model: 'test',
        reasoning_effort: null,
        access: 'full',
        workspace_folder: '/',
        workspace_path_policy: 'executor_default',
        role_materials: {
          role_text: '',
          identity_environment_variables: [
            ['PLAN_TICKET_ID', 't_missing1'],
            ['PLAN_TICKET_WORKSPACE_MANAGED', '1'],
            ['PLAN_TICKET_PROJECT_ID', 'project_wren'],
          ],
        },
      },
    };
    await expect(
      localize_start(missing_repo_start, reference, 'capability', root, options),
    ).rejects.toThrow(BackendSpawnFailed);
    expect(existsSync(join(paths.ticket_folders, 't_missing1', 'worktree'))).toBe(false);

    const ticket_id = 't_c1aned01';
    const start_for = (id: string): StartRun => ({
      ...missing_repo_start,
      workspace_repository: { repository_url: remote, default_branch: 'main' },
      resolved_start: {
        ...missing_repo_start.resolved_start,
        role_materials: {
          role_text: '',
          identity_environment_variables: [
            ['PLAN_TICKET_ID', id],
            ['PLAN_TICKET_WORKSPACE_MANAGED', '1'],
            ['PLAN_TICKET_PROJECT_ID', 'project_wren'],
          ],
        },
      },
    });
    const managed_start = start_for(ticket_id);
    const worktree = join(paths.ticket_folders, ticket_id, 'worktree');
    // Gap: a first clone can fail after transport initialization. Neither a thread nor
    // a durable registration may escape, and a retry must get the latest branch.
    const events: string[] = [];
    const unexpected = async (): Promise<never> => {
      throw new Error('Unexpected native call');
    };
    const register = vi.fn(async () => {
      expect(await readFile(join(worktree, 'README.md'), 'utf8')).toBe('hello\n');
      events.push('registered');
    });
    const owner = new MachineNativeChildren({
      ...options,
      register_workspace: register,
      factory: () =>
        Object.assign(
          () => ({
            stop_outside_lock: false,
            withdraw_delivery: unexpected,
            detach: unexpected,
            write_prompt: unexpected,
            steer: unexpected,
            cancel_running_turn: unexpected,
            answer_permission_ask: unexpected,
            answer_user_input: unexpected,
            async start(_resolved: unknown, launch: { before_thread?: () => Promise<void> }) {
              events.push('transport');
              await launch.before_thread?.();
              events.push('thread');
            },
            async stop() {
              events.push('stop');
            },
          }),
          { can_overlap_checkout: true },
        ),
    });
    const invoke = () => {
      events.push('admitted');
    };
    if (process.platform === 'linux') {
      await expect(
        owner.start(
          reference,
          {
            ...managed_start,
            workspace_repository: { repository_url: remote, default_branch: 'missing' },
          },
          invoke,
        ),
      ).rejects.toThrow('Ticket worktree unavailable');
      expect(register).not.toHaveBeenCalled();
      expect(events.splice(0)).toEqual(['transport', 'stop']);
      expect(existsSync(worktree)).toBe(false);
      // A retirement during the home acknowledgement must still fence thread creation.
      register.mockImplementationOnce(async () => {
        events.push('retired');
        owner.begin_retirement(reference);
      });
      const retired = start_for('t_c1aned02');
      await expect(owner.start(reference, retired, invoke)).rejects.toThrow('retiring');
      expect(events.splice(0)).toEqual(['transport', 'retired', 'stop']);
    }
    const child = await owner.start(reference, managed_start, invoke);
    const cloned = child.localized_start;
    expect(events).toEqual(
      process.platform === 'linux'
        ? ['transport', 'registered', 'admitted', 'thread']
        : ['registered', 'admitted', 'transport', 'thread'],
    );
    await owner.stop_child(reference, () => {});
    expect(cloned.workspace_folder).toBe(join(paths.ticket_folders, 't_c1aned01'));
    expect(existsSync(join(worktree, 'README.md'))).toBe(true);
    expect(existsSync(join(paths.workspace, 'projects'))).toBe(false);
    // Reuse the same repo and launch through both cleanup boundaries.
    const folder = cloned.workspace_folder;
    mkdirSync(join(folder, 'logs'), { recursive: true });
    mkdirSync(join(folder, 'artifacts'), { recursive: true });
    writeFileSync(join(folder, 'logs', 'keep.md'), 'log');
    writeFileSync(join(folder, 'artifacts', 'evidence.md'), 'artifact');
    const lifecycle = new Map([[ticket_id, { ticket_id, ended_at: 1, deleted: false }]]);
    const cleanup_options = {
      git_execution: options.workspace_git,
      snapshot_ticket_scratch: (id: string) => snapshot_ticket_scratch(id, root),
      prune_ticket_scratch: (id: string, names: readonly string[]) =>
        prune_ticket_scratch(id, names, root),
    };
    const session_paths = [
      join(root, '.codex', 'sessions', 'rollout.jsonl'),
      join(root, '.claude', 'projects', 'ticket', 'session.jsonl'),
      join(root, '.gemini', 'antigravity-cli', 'conversations', 'session.db'),
      join(root, '.gemini', 'antigravity-cli', 'brain', 'session', 'memory'),
    ];
    for (const path of session_paths) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, 'session data');
    }
    const scratch = join(root, '.pw', `${ticket_id}-123456`);
    mkdirSync(join(root, '.pw'), { mode: 0o700 });
    for (const cleanup_at of [2, 1 + RETENTION_SECONDS]) {
      mkdirSync(scratch);
      writeFileSync(join(worktree, 'ignored-output'), 'build output');
      const cleaned = await cleanup_local_workspaces(
        paths.ticket_folders,
        lifecycle,
        cleanup_at,
        cleanup_options,
      );
      expect(cleaned.removed, JSON.stringify(cleaned.skipped)).toContain(
        cleanup_at === 2 ? worktree : folder,
      );
      expect(existsSync(scratch)).toBe(false);
      for (const path of session_paths) expect(await readFile(path, 'utf8')).toBe('session data');
      expect(existsSync(worktree)).toBe(false);
      expect(existsSync(join(folder, 'logs', 'keep.md'))).toBe(true);
      expect(existsSync(join(folder, 'artifacts', 'evidence.md'))).toBe(cleanup_at === 2);
      const resumed = await localize_start(
        { ...managed_start, vendor_session_cursor: 'same-session' },
        reference,
        'capability',
        root,
        options,
      );
      expect(resumed.workspace_folder).toBe(folder);
      expect(existsSync(join(worktree, 'README.md'))).toBe(true);
    }
  } finally {
    children.seal();
    await children.settled();
    await rm(root, { recursive: true, force: true });
  }
});

// Gap: every earlier start carries a Ticket identity. A Chief or Manager start must find its own
// home, on the server's folders or the machine's, without any Ticket step or Worker setting.
// Reuse the synthetic native options without a provider, listener, or Git child.
test('the Chief and a Manager start in their own homes, with no Ticket step or Worker identity', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mac-supervisor-launch-'));
  try {
    const reference = {
      executor_incarnation: 'inc',
      child_id: 'child',
      conversation_id: 'conversation',
    };
    const start = (identity: [string, string][]): StartRun => ({
      canonical_skill_snapshot: { required_skill_names: [], sources: [] },
      resolved_start: {
        conversation_id: reference.conversation_id,
        backend_key: 'claude',
        model: 'test',
        reasoning_effort: null,
        access: 'full',
        // The server's own path, which another machine does not have.
        workspace_folder: '/server/data/files/chief',
        workspace_path_policy: 'home_relative',
        role_materials: { role_text: 'role', identity_environment_variables: identity },
      },
      workspace_home_relative: 'server/data/files/chief',
    });
    const localize = (paths: ExecutorPaths, input: StartRun) => {
      const options = native_fixture_options({
        paths,
        workspace_home: root,
        native_skill_home: () => ({ path: root, skills_directory: 'skills' }),
        snapshot_directory: root,
        factory: () => () => {
          throw new Error('No native process belongs to localization');
        },
        on_failure: (error) => {
          throw error;
        },
      });
      return localize_start(input, reference, 'capability', root, {
        ...options,
        event_sink: () => ({ async report() {} }),
      }).then((localized) => ({ localized }));
    };
    const manager = start([
      ['PLAN_ACTOR', 'manager'],
      ['PLAN_MANAGER_ID', 'm_one'],
    ]);

    // Another machine keeps its own folders and writes the Manager's home files itself.
    const own = new ExecutorPaths(join(root, 'machine'));
    const { localized: remote } = await localize(own, manager);
    const home = join(root, 'machine', 'managers', 'm_one');
    expect(remote.workspace_folder).toBe(home);
    expect((await stat(join(home, 'artifacts'))).isDirectory()).toBe(true);
    expect((await stat(join(home, 'logs'))).isDirectory()).toBe(true);
    expect(existsSync(join(home, 'CLAUDE.md'))).toBe(true);
    expect(remote.role_materials!.role_text).toBe(
      `role\nThe repositories on this machine are under ${root}.`,
    );
    const environment = new Map(remote.role_materials!.identity_environment_variables);
    expect(environment.has('PLAN_TICKET_ARTIFACTS_DIR')).toBe(false);
    expect(environment.get('PLAN_MANAGER_ID')).toBe('m_one');
    // Worker priority, scratch and per-Ticket process records follow this identity.
    expect(worker_ticket_id(remote)).toBeNull();

    // The replacement start binds the private directory before the provider sees it.
    writeFileSync(join(home, 'CLAUDE.md'), 'the existing provider workspace');
    writeFileSync(
      join(own.root, 'manager-workspaces.json'),
      JSON.stringify({ m_missing: 'missing-home' }),
    );
    const rebound = new ExecutorPaths(own.root);
    const replacement = {
      ...start([
        ['PLAN_ACTOR', 'manager'],
        ['PLAN_MANAGER_ID', 'm_new'],
      ]),
      previous_manager_id: 'm_one',
      vendor_session_cursor: 'existing-provider-session',
    };
    const { localized: continued } = await localize(rebound, replacement);
    expect(continued.workspace_folder).toBe(remote.workspace_folder);
    expect(
      new Map(continued.role_materials!.identity_environment_variables).get('PLAN_MANAGER_ID'),
    ).toBe('m_new');
    expect(await readFile(join(continued.workspace_folder, 'CLAUDE.md'), 'utf8')).toBe(
      'the existing provider workspace',
    );
    expect(existsSync(join(own.managers, 'm_new'))).toBe(false);
    await expect(localize(rebound, manager)).rejects.toThrow('belongs to its replacement identity');
    await expect(
      localize(
        rebound,
        start([
          ['PLAN_ACTOR', 'manager'],
          ['PLAN_MANAGER_ID', 'm_missing'],
        ]),
      ),
    ).rejects.toThrow('Manager home unavailable');
    expect(existsSync(join(own.managers, 'missing-home'))).toBe(false);

    // A former home retains its saved private path, including the former served root.
    const former_files = join(root, 'former-home', 'data', 'files');
    const former_root = join(root, 'former-machine');
    mkdirSync(former_root);
    writeFileSync(
      join(former_root, 'server-folders.json'),
      JSON.stringify({
        tickets: join(former_files, 'tickets'),
        chief: join(former_files, 'chief'),
        managers: join(former_files, 'sprint-items'),
      }),
    );
    const former = new ExecutorPaths(
      former_root,
      launch_server_folders(former_root, HOME_MACHINE_ID, 'https://new-home.invalid'),
    );
    await expect(localize(former, replacement)).rejects.toThrow('Cannot find the workspace');
    expect(existsSync(former.managers)).toBe(false);
    const former_home = join(former_files, 'sprint-items', 'm_one');
    mkdirSync(former_home, { recursive: true });
    writeFileSync(join(former_home, 'CLAUDE.md'), 'former home memory');
    expect((await localize(former, replacement)).localized.workspace_folder).toBe(former_home);
    expect(await readFile(join(former_home, 'CLAUDE.md'), 'utf8')).toBe('former home memory');
    expect(existsSync(join(former.managers, 'm_new'))).toBe(false);
    const fresh = start([
      ['PLAN_ACTOR', 'manager'],
      ['PLAN_MANAGER_ID', 'm_fresh'],
    ]);
    expect((await localize(former, fresh)).localized.workspace_folder).toBe(
      join(former_files, 'managers', 'm_fresh'),
    );

    // Machine code also prepares the Manager home on the local link.
    const served = join(root, 'data', 'files');
    const shared = new ExecutorPaths(join(root, 'shared'), {
      tickets: join(served, 'tickets'),
      chief: join(served, 'chief'),
      managers: join(served, 'managers'),
    });
    const served_home = join(served, 'managers', 'm_one');
    mkdirSync(served_home, { recursive: true });
    const { localized: local } = await localize(shared, manager);
    expect(local.workspace_folder).toBe(served_home);
    expect((await stat(join(served_home, 'artifacts'))).isDirectory()).toBe(true);
    expect(existsSync(join(served_home, 'logs'))).toBe(true);
    expect(await readFile(join(served_home, 'CLAUDE.md'), 'utf8')).toContain(
      'Your job is in the `panels-manager` skill',
    );
    expect(existsSync(join(served_home, 'rules'))).toBe(true);
    // A fresh install: the first Chief starts with no home, and Panels sets one up.
    const chief_home = join(served, 'chief');
    const chief_start = start([['PLAN_ACTOR', 'chief']]);
    const { localized: chief } = await localize(shared, chief_start);
    expect(chief.workspace_folder).toBe(chief_home);
    expect(readdirSync(chief_home).sort()).toEqual(['AGENTS.md', 'CLAUDE.md', 'logs', 'rules']);
    for (const name of ['CLAUDE.md', 'AGENTS.md'])
      expect(await readFile(join(chief_home, name), 'utf8')).toBe(agent_home_text('chief'));
    // The home is the Chief's after that. A next start writes nothing, also through the link
    // from AGENTS.md to CLAUDE.md that a Chief can choose.
    writeFileSync(join(chief_home, 'CLAUDE.md'), 'my own router');
    rmSync(join(chief_home, 'AGENTS.md'));
    symlinkSync('CLAUDE.md', join(chief_home, 'AGENTS.md'));
    await localize(shared, chief_start);
    expect(await readFile(join(chief_home, 'CLAUDE.md'), 'utf8')).toBe('my own router');
    expect(readlinkSync(join(chief_home, 'AGENTS.md'))).toBe('CLAUDE.md');
    expect(readdirSync(chief_home).sort()).toEqual(['AGENTS.md', 'CLAUDE.md', 'logs', 'rules']);
    expect(existsSync(join(served, 'tickets'))).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
