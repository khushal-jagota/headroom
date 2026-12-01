/** Job lifecycle decisions must never depend on a stale or inaccessible PID. */
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { WorkerSupervisor } from './service.ts';
import { WorkerSupervisionRuntime } from './runtime.ts';
import { inspect_record, reconcile, stop_record } from './inspection.ts';
import * as records from './records.ts';
import { RECORD_ROOT_ENV, START_SECONDS } from './config.ts';
import { run_proxy } from '../platform_runtime/darwin/launchd/proxy.ts';
import {
  WORKER_LAUNCHER_MODE,
  app_launcher_start_budget,
} from '../platform_runtime/darwin/launchd/configuration.ts';
import { add_launch_step } from '../platform_runtime/darwin/launchd/steps.ts';
import { connect_channel } from '../platform_runtime/darwin/launchd/transport.ts';
import type {
  WorkerJobIdentity,
  WorkerJobPrimitives,
  WorkerProcessPrimitives,
} from './contracts.ts';

const roots: string[] = [];
const runtimes: WorkerSupervisionRuntime[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
const no_process_evidence: WorkerProcessPrimitives = {
  owns_isolated_session_members: false,
  requires_containment: false,
  async host_boot() {
    return { host: 'darwin:test', boot: 'boot' };
  },
  async snapshot() {
    throw new Error('PID inventory must not decide job custody');
  },
  async is_absent() {
    throw new Error('stale PID returned EPERM');
  },
  async signal() {
    throw new Error('no PID signals are authorized');
  },
  prepare_launch() {
    throw new Error('no PID bootstrap');
  },
};
class Jobs implements WorkerJobPrimitives {
  state: 'absent' | 'loaded' | 'running' = 'absent';
  stopped = 0;
  swept = 0;
  fail_stop = false;
  /** Seconds each launchctl bootstrap takes, by attempt: the app first, then bare Node. */
  bootstrap_delays: number[] = [];
  /** Plays the launch entry once launchd would start it. */
  started_entry: ((plist: string) => Promise<void>) | undefined;
  async bootstrap(_job: WorkerJobIdentity, plist: string, deadline: number) {
    const delay = this.bootstrap_delays.shift() ?? 0;
    const remaining = deadline - performance.now() / 1000;
    await pause(Math.max(0, Math.min(delay, remaining)) * 1000);
    // launchctl runs under the deadline, as DarwinWorkerJobs.command does.
    if (delay >= remaining) throw new Error('Mac Worker job command deadline expired');
    this.state = 'running';
    void this.started_entry?.(plist);
  }
  identity(_root: string, token: string): WorkerJobIdentity {
    return {
      domain: `gui/${process.getuid!()}`,
      label: `com.panels.worker.${'a'.repeat(20)}.${token}`,
    };
  }
  async status() {
    return this.state;
  }
  async sweep() {
    this.swept++;
  }
  async stop() {
    this.stopped++;
    if (this.fail_stop) throw new Error('launchd denied job removal');
    this.state = 'absent';
  }
}
function runtime(jobs: Jobs) {
  const value = new WorkerSupervisionRuntime({ primitives: no_process_evidence, jobs });
  runtimes.push(value);
  return value;
}
const worker_launch = { conversation_id: 'conversation', worker_ticket_id: 'test-ticket' };
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'job-custody-'));
  roots.push(root);
  const jobs = new Jobs();
  const owner = runtime(jobs);
  const environment = { PLAN_TICKET_ID: 'test-ticket', [RECORD_ROOT_ENV]: root };
  const supervisor = await WorkerSupervisor.create(environment, root, {
    runtime: owner,
    ...worker_launch,
  });
  return { root, jobs, owner, environment, supervisor };
}

test('new Mac custody rejects a duplicate and retires by job label despite unavailable PID evidence', async () => {
  const { root, jobs, owner, environment, supervisor } = await setup();
  expect(await records.read(supervisor.path)).toMatchObject({
    owner: null,
    root: null,
    processes: [],
  });
  await expect(
    WorkerSupervisor.create(environment, root, { runtime: owner, ...worker_launch }),
  ).rejects.toThrow('retained Worker job');
  jobs.state = 'running';
  const record = await records.read(supervisor.path);
  record.state = 'running';
  await records.write(supervisor.path, record);
  expect((await inspect_record(supervisor.path, { runtime: owner })).complete).toBe(false);
  expect((await stop_record(supervisor.path, { runtime: owner })).complete).toBe(true);
  expect(jobs.stopped).toBe(1);
  expect((await records.read(supervisor.path)).launch_revoked).toBe(true);
  expect(owner.active_jobs.size).toBe(0);
  const natural = await WorkerSupervisor.create(environment, root, {
    runtime: owner,
    ...worker_launch,
  });
  const natural_record = await records.read(natural.path);
  natural_record.state = 'running';
  await records.write(natural.path, natural_record);
  expect((await inspect_record(natural.path, { runtime: owner })).complete).toBe(true);
  expect(jobs.swept).toBe(1);
  expect((await records.read(natural.path)).state).toBe('complete');
});

test('a fresh executor removes loaded crash residue before a new launch and retains refusal evidence', async () => {
  const { root, jobs, supervisor } = await setup();
  jobs.state = 'loaded';
  const recovered = runtime(jobs);
  jobs.fail_stop = true;
  expect((await reconcile(root, { runtime: recovered })).complete).toBe(false);
  expect((await records.read(supervisor.path)).launch_revoked).toBe(true);
  jobs.fail_stop = false;
  const notice = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const residue = await records.read(supervisor.path);
  residue.launchd_socket_directory = '/outside-the-private-transport-root';
  await records.write(supervisor.path, residue);
  expect((await reconcile(root, { runtime: recovered })).complete).toBe(true);
  const retained = await records.read(supervisor.path);
  expect(retained.state).toBe('complete');
  expect(notice).toHaveBeenCalledWith(
    expect.stringContaining('transport cleanup did not finish'),
    '/outside-the-private-transport-root',
    expect.any(Error),
  );
  delete retained.launchd_socket_directory;
  await records.write(supervisor.path, retained);
  expect((await reconcile(root, { runtime: recovered })).complete).toBe(true);
  expect(jobs.state).toBe('absent');
});

test('a changed recorded label never authorizes cleanup of another job', async () => {
  const { jobs, owner, supervisor } = await setup();
  const record = await records.read(supervisor.path);
  const label = record.launchd!.label;
  record.launchd = {
    ...record.launchd!,
    label: label.slice(0, -1) + (label.endsWith('0') ? '1' : '0'),
  };
  await records.write(supervisor.path, record);
  expect((await stop_record(supervisor.path, { runtime: owner })).complete).toBe(false);
  expect(jobs.stopped).toBe(0);
});

test('the app-launcher budget nests every timer inside the next, with room for the entry', () => {
  const budget = app_launcher_start_budget();
  expect(budget.proxy).toBe(30);
  expect(budget.entry).toBeLessThan(budget.app_attempt);
  expect(budget.app_attempt).toBeLessThan(budget.proxy);
  // The entry's slice follows admission, so the executor covers it with a margin to spare.
  expect(budget.executor).toBeGreaterThan(budget.proxy + budget.entry);
});

/** A launcher file that passes the app binary check. */
async function usable_app(root: string): Promise<string> {
  const app = join(root, 'Panels');
  await writeFile(app, `${WORKER_LAUNCHER_MODE}\0`);
  await chmod(app, 0o755);
  return app;
}
const scaled = { proxy: 1.2, app_attempt: 0.6, entry: 0.2, executor: 1.6 };

test('a slow launch step fails in the proxy first, and the executor reports its reason and step', async () => {
  const { root, jobs, supervisor } = await setup();
  // The app attempt overruns its share. The bare Node fallback overruns what is left.
  jobs.bootstrap_delays = [5, 5];
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  await expect(
    run_proxy(supervisor.path, ['/provider'], await usable_app(root), { jobs, budget: scaled }),
  ).rejects.toThrow('deadline expired');
  const record = await records.read(supervisor.path);
  expect(record).toMatchObject({
    state: 'bootstrap_failed',
    launch_revoked: true,
    launch_failed_step: 'node bootstrap',
    reason:
      'App-launcher launch failed during node bootstrap: Mac Worker job command deadline expired',
  });
  expect(record.launch_steps!.map(({ step }) => step)).toEqual([
    'proxy_started',
    'app_usable',
    'app_failed',
  ]);
  const refusal = supervisor.started(process.pid);
  await expect(refusal).rejects.toThrow(
    /^App-launcher launch failed during node bootstrap: .*\(failed step: node bootstrap; steps: proxy_started 0\.00s, app_usable \+\d+\.\d\ds, app_failed \+0\.[5-9]\d+s\)$/,
  );
  await expect(refusal).rejects.not.toThrow('Launch pending');
  expect(logged).toHaveBeenCalledWith(expect.stringContaining('failed step: node bootstrap'));
});

test('a slow launch step inside its share starts the Worker', async () => {
  const { root, jobs, supervisor } = await setup();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  // Scaled: half of the app share stands for a 7.5 s launchctl bootstrap in a 15 s share.
  jobs.bootstrap_delays = [0.3];
  jobs.started_entry = async (plist) => {
    // Play entry.ts: authenticate each channel, wait for admission, record the start, exit 0.
    const argv = [...(await readFile(plist, 'utf8')).matchAll(/<string>([^<]*)<\/string>/g)].map(
      (match) => match[1]!,
    );
    const at = argv.findIndex((value) => /^\/tmp\/panels-worker-/.test(value));
    const [directory, token] = [argv[at]!, argv[at + 1]!];
    const [input, output, error, control] = await Promise.all(
      (['stdin', 'stdout', 'stderr', 'control'] as const).map((channel) =>
        connect_channel(directory, token, channel),
      ),
    );
    control!.resume();
    await new Promise((resolve) => control!.once('data', resolve));
    await records.locked(supervisor.path, performance.now() / 1000 + 1, async () => {
      const record = await records.read(supervisor.path);
      add_launch_step(record, 'cli_spawned');
      add_launch_step(record, 'running');
      record.state = 'running';
      await records.write(supervisor.path, record);
    });
    input!.destroy();
    output!.end();
    error!.end();
    control!.end(JSON.stringify({ code: 0 }));
  };
  const code = await run_proxy(supervisor.path, ['/provider'], await usable_app(root), {
    jobs,
    budget: scaled,
  });
  expect(code).toBe(0);
  const record = await records.read(supervisor.path);
  expect(record.launch_failed_step).toBeUndefined();
  expect(record.launch_steps!.map(({ step }) => step)).toEqual([
    'proxy_started',
    'app_usable',
    'app_bootstrapped',
    'app_connected',
    'admitted',
    'cli_spawned',
    'running',
  ]);
});

test('the executor waits past the old five seconds, and never reports the placeholder', async () => {
  const root = await mkdtemp(join(tmpdir(), 'job-custody-'));
  roots.push(root);
  const jobs = new Jobs();
  let now = 0;
  const owner = new WorkerSupervisionRuntime({
    primitives: no_process_evidence,
    jobs,
    clock: () => (now += 0.5),
  });
  runtimes.push(owner);
  const environment = { PLAN_TICKET_ID: 'test-ticket', [RECORD_ROOT_ENV]: root };
  const slow = await WorkerSupervisor.create(environment, root, {
    runtime: owner,
    ...worker_launch,
  });
  const starting = slow.started(process.pid);
  while (now < START_SECONDS * 3) await pause(5);
  const record = await records.read(slow.path);
  record.state = 'running';
  await records.write(slow.path, record);
  jobs.state = 'running';
  await expect(starting).resolves.toBeUndefined();
  // A proxy that ends without a recorded reason leaves only the placeholder.
  const ended = await records.read(slow.path);
  Object.assign(ended, { state: 'pending', reason: 'Launch pending', launch_revoked: true });
  ended.launch_steps = [{ step: 'proxy_started', at: 0 }];
  await records.write(slow.path, ended);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await expect(slow.started(process.pid)).rejects.toThrow(
    'App-launcher launch ended before registration (last step: proxy_started; steps: proxy_started 0.00s)',
  );
});
