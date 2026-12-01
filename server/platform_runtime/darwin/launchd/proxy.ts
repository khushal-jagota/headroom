/** Provider-facing pipes stay local; launchd owns the actual Worker job. */
import { createServer, type Server, type Socket } from 'node:net';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { userInfo } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ChildProcesses, OneShotChildren } from '../../../lifecycle/owned_processes.ts';
import { monotonic_seconds } from '../../../lifecycle/configuration.ts';
import { copy_environment } from '../../../core/environment.ts';
import { observe_promise } from '../../../core/promise_observer.ts';
import { STOP_SECONDS } from '../../../worker_supervision/config.ts';
import * as records from '../../../worker_supervision/records.ts';
import { MACHINE_WORKER_APP_ENV } from '../../../executor/machine/configuration.ts';
import { mac_installation_paths } from '../../../executor/machine/platform.ts';
import { start_worker_job, usable_worker_launcher } from './launcher.ts';
import { app_launcher_start_budget, type AppLauncherStartBudget } from './configuration.ts';
import { DarwinWorkerJobs } from './adapter.ts';
import { channels, type Channel, job_plist, cleanup_transport } from './transport.ts';
import { add_launch_step, record_launch_step } from './steps.ts';

export async function run_proxy(
  record_path: string,
  command: readonly string[],
  launcher_path = process.env[MACHINE_WORKER_APP_ENV] ??
    mac_installation_paths(userInfo().homedir).app_executable,
  options: {
    jobs?: Pick<DarwinWorkerJobs, 'bootstrap' | 'stop'>;
    budget?: AppLauncherStartBudget;
  } = {},
): Promise<number> {
  const budget = options.budget ?? app_launcher_start_budget();
  const children = new ChildProcesses();
  const probes = new OneShotChildren(children);
  const jobs = options.jobs ?? new DarwinWorkerJobs({ children: probes });
  const record = await records.read(record_path);
  const job = record.launchd;
  if (!job || !command.length) throw new Error('Mac Worker proxy requires a job and command');
  let directory = '';
  let token = '';
  let attempt_failure = Promise.withResolvers<never>();
  void attempt_failure.promise.catch(() => {});
  const servers: Server[] = [];
  const sockets = new Set<Socket>();
  const interrupted = Promise.withResolvers<never>();
  let interruption: Error | undefined;
  const stop = () => {
    interruption = new Error('Mac Worker proxy stopped');
    interrupted.reject(interruption);
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  // Every reject has an observer before startup performs asynchronous work.
  void interrupted.promise.catch(() => {});
  let admitted = false;
  let removed = false;
  // The step under way. A failure names it in the record.
  let step = 'app check';
  try {
    const deadline = monotonic_seconds() + budget.proxy;
    await record_launch_step(record_path, 'proxy_started');
    const close_transport = async () => {
      for (const socket of sockets) socket.destroy();
      await Promise.all(
        servers
          .splice(0)
          .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
      );
      if (directory) await cleanup_transport(directory);
    };
    const app = await usable_worker_launcher(launcher_path);
    await record_launch_step(record_path, app === null ? 'app_unusable' : 'app_usable');
    const ready = await start_worker_job({
      app,
      command: [
        process.execPath,
        fileURLToPath(new URL('./entry.ts', import.meta.url)),
        record_path,
      ],
      notice: (message) => console.warn(message),
      remove_failed_attempt: async () => {
        if (interruption) throw interruption;
        step = 'app attempt removal';
        await record_launch_step(record_path, 'app_failed');
        await records.locked(record_path, deadline, async () => {
          const current = await records.read(record_path);
          if (current.launch_revoked || current.state === 'complete')
            throw new Error('Mac Worker launch authorization was revoked');
          await jobs.stop(job, deadline);
        });
        await close_transport();
      },
      attempt: async (argv) => {
        if (interruption) throw interruption;
        const kind = argv[0] === process.execPath ? 'node' : 'app';
        step = `${kind} transport setup`;
        directory = await mkdtemp('/tmp/panels-worker-');
        token = randomBytes(32).toString('hex');
        attempt_failure = Promise.withResolvers<never>();
        void attempt_failure.promise.catch(() => {});
        const this_attempt_failure = attempt_failure;
        const failure = (error: unknown) => this_attempt_failure.reject(error);
        const connected = new Map<Channel, Promise<Socket>>();
        for (const channel of channels) {
          const accepted = Promise.withResolvers<Socket>();
          let selected = false;
          const server = createServer({ allowHalfOpen: true }, (socket) => {
            sockets.add(socket);
            socket.once('close', () => sockets.delete(socket));
            socket.on('error', failure);
            let header = Buffer.alloc(0);
            const authenticate = (chunk: Buffer) => {
              header = Buffer.concat([header, chunk]);
              const end = header.indexOf(10);
              if (end < 0 && header.length <= 128) return;
              if (end < 0 || header.subarray(0, end).toString('utf8') !== token || selected) {
                socket.destroy();
                return;
              }
              selected = true;
              socket.pause();
              socket.off('data', authenticate);
              if (header.length > end + 1) socket.unshift(header.subarray(end + 1));
              accepted.resolve(socket);
              server.close();
            };
            socket.on('data', authenticate);
          });
          servers.push(server);
          await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(join(directory, channel), resolve);
          });
          connected.set(channel, accepted.promise);
        }

        const plist = join(directory, 'job.plist');
        await writeFile(
          plist,
          job_plist(
            job.label,
            [...argv, directory, token, ...command],
            copy_environment(process.env),
            process.cwd(),
            { lower_priority: record.worker_priority !== false },
          ),
          { mode: 0o600, flag: 'wx' },
        );
        const attempt_deadline =
          kind === 'node' ? deadline : Math.min(deadline, monotonic_seconds() + budget.app_attempt);
        step = `${kind} bootstrap`;
        await records.locked(record_path, attempt_deadline, async () => {
          const current = await records.read(record_path);
          if (current.launch_revoked || current.state === 'complete')
            throw new Error('Mac Worker launch authorization was revoked');
          current.launchd_socket_directory = directory;
          await records.write(record_path, current);
          admitted = true;
          await jobs.bootstrap(job, plist, attempt_deadline);
          add_launch_step(current, `${kind}_bootstrapped`);
          await records.write(record_path, current);
        });
        step = `${kind} connection`;
        const connected_sockets = await observe_promise(
          Promise.race([
            Promise.all(channels.map((channel) => connected.get(channel)!)),
            interrupted.promise,
            attempt_failure.promise,
          ]),
          Math.max(0, attempt_deadline - monotonic_seconds()) * 1000,
        );
        if (!connected_sockets.completed)
          throw new Error('Mac Worker transport connection deadline expired');
        await record_launch_step(record_path, `${kind}_connected`);
        return connected_sockets.value;
      },
    });
    const [input, output, error, control] = ready;
    process.stdin.pipe(input!);
    output!.pipe(process.stdout, { end: false });
    error!.pipe(process.stderr, { end: false });
    const drained = (socket: Socket): Promise<void> =>
      new Promise((resolve, reject) => {
        socket.once('end', resolve);
        socket.once('error', reject);
      });
    const outputs = Promise.all([drained(output!), drained(error!)]);
    void outputs.catch(() => {});
    const outcome = new Promise<number>((resolve, reject) => {
      let text = '';
      control!.on('data', (chunk: Buffer) => {
        text += chunk.toString('utf8');
        if (text.length > 1024) reject(new Error('Mac Worker exit response is too large'));
      });
      control!.once('end', () => {
        try {
          const value: unknown = JSON.parse(text);
          if (
            value === null ||
            typeof value !== 'object' ||
            !('code' in value) ||
            !Number.isInteger(value.code) ||
            (value.code as number) < 0 ||
            (value.code as number) > 255
          )
            throw new Error('Mac Worker exit response is invalid');
          resolve(value.code as number);
        } catch (error) {
          reject(error);
        }
      });
      control!.once('error', reject);
      control!.resume();
    });
    // Only this admission permits entry.ts to spawn the provider. No fallback
    // occurs after this point, even if the provider exits before registration.
    if (interruption) throw interruption;
    step = 'provider start';
    await record_launch_step(record_path, 'admitted');
    control!.write('start\n');
    const code = await Promise.race([outcome, interrupted.promise, attempt_failure.promise]);
    // A detached marked descendant can retain the provider's stream descriptors.
    // Remove the job and sweep descendants before waiting for their output EOF.
    await records.locked(record_path, monotonic_seconds() + STOP_SECONDS, async () => {
      const current = await records.read(record_path);
      current.launch_revoked = true;
      await records.write(record_path, current);
      await jobs.stop(job, monotonic_seconds() + STOP_SECONDS);
      await cleanup_transport(directory);
      current.state = 'complete';
      current.reason = 'Mac Worker job ended and was removed';
      await records.write(record_path, current);
      removed = true;
    });
    await Promise.race([outputs, interrupted.promise, attempt_failure.promise]);
    return code;
  } catch (error) {
    await record_launch_failure(record_path, step, error);
    throw error;
  } finally {
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
    process.stdin.unpipe();
    process.stdin.pause();
    // Preserve durable evidence if removal fails. Recovery uses this same job.
    try {
      if (admitted && !removed)
        await records.locked(record_path, monotonic_seconds() + STOP_SECONDS, async () => {
          const current = await records.read(record_path);
          current.launch_revoked = true;
          await records.write(record_path, current);
          await jobs.stop(job, monotonic_seconds() + STOP_SECONDS);
          removed = true;
        });
    } finally {
      for (const socket of sockets) socket.destroy();
      await Promise.all(
        servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
      );
      probes.seal();
      await probes.settled();
      children.seal();
      await children.settled();
      if (!admitted || removed) await cleanup_transport(directory);
    }
  }
}
/**
 * Writes the real reason before the job is removed, so the executor reports it instead of the
 * placeholder. A launch that already started keeps its own record.
 */
async function record_launch_failure(
  record_path: string,
  step: string,
  error: unknown,
): Promise<void> {
  try {
    await records.locked(record_path, monotonic_seconds() + STOP_SECONDS, async () => {
      const current = await records.read(record_path);
      if (current.state === 'running' || current.state === 'complete') return;
      const message = error instanceof Error ? error.message : String(error);
      Object.assign(current, {
        state: 'bootstrap_failed',
        launch_failed_step: step,
        reason: `App-launcher launch failed during ${step}: ${message}`,
        launch_revoked: true,
      });
      await records.write(record_path, current);
    });
  } catch (record_error) {
    console.error('App-launcher launch failure was not recorded:', record_error);
  }
}
async function main(): Promise<void> {
  const [record, ...command] = process.argv.slice(2);
  if (!record || !command.length) throw new Error('Mac Worker proxy command is missing');
  process.exitCode = await run_proxy(record, command);
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  await main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
