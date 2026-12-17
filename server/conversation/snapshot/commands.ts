/** Own every command group until exit, including request cancellation and shutdown. */
import type { OwnedOneShotChildren } from '../../lifecycle/contracts.ts';
import type { ChildProcess } from 'node:child_process';
import { OneShotChildren } from '../../lifecycle/one_shot_children.ts';
import type { CommandOutcome } from './contracts.ts';
export interface BackendCommandOptions {
  timeout_seconds: number;
  environment_overrides?: Readonly<Record<string, string>>;
  signal?: AbortSignal;
}
export class BackendCommands {
  private readonly children: OwnedOneShotChildren;
  constructor(children: OwnedOneShotChildren = new OneShotChildren()) {
    this.children = children;
  }
  private readonly controller = new AbortController();
  private readonly pending = new Set<Promise<CommandOutcome>>();
  run(
    argv: readonly string[],
    options: BackendCommandOptions,
    environment: Readonly<NodeJS.ProcessEnv> = process.env,
  ): Promise<CommandOutcome> {
    const signal = options.signal
      ? AbortSignal.any([options.signal, this.controller.signal])
      : this.controller.signal;
    signal.throwIfAborted();
    const operation = new Promise<CommandOutcome>((resolve, reject) => {
      const output: Buffer[] = [];
      const error: Buffer[] = [];
      let timed_out = false;
      let reaped = false;
      const stop_owned = (owned: ChildProcess) => {
        if (reaped || owned.exitCode !== null || owned.signalCode !== null) return;
        try {
          if (owned.pid !== undefined) process.kill(-owned.pid, 'SIGKILL');
        } catch (failure) {
          if ((failure as NodeJS.ErrnoException).code !== 'ESRCH')
            console.warn(`backend command group ${owned.pid} could not be killed`, failure);
          if (!reaped && owned.exitCode === null && owned.signalCode === null)
            owned.kill('SIGKILL');
        }
      };
      const child = this.children.spawn(
        argv[0],
        argv.slice(1),
        {
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: true,
          env: { ...environment, ...options.environment_overrides },
        },
        stop_owned,
      );
      const close_pipes = () => {
        child.stdout!.destroy();
        child.stderr!.destroy();
      };
      const stop_or_close_pipes = () => {
        if (reaped || child.exitCode !== null || child.signalCode !== null) close_pipes();
        else stop_owned(child);
      };
      const abort = () => stop_or_close_pipes();
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) stop_or_close_pipes();
      const timer = setTimeout(() => {
        timed_out = true;
        stop_or_close_pipes();
      }, options.timeout_seconds * 1000);
      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        close_pipes();
      };
      child.stdout!.on('data', (chunk: Buffer) => output.push(chunk));
      child.stderr!.on('data', (chunk: Buffer) => error.push(chunk));
      child.once('error', (failure) => {
        if (child.pid === undefined) reaped = true;
        cleanup();
        if (signal.aborted) reject(signal.reason);
        else resolve({ exit_code: -1, standard_output: '', standard_error: failure.message });
      });
      child.once('exit', () => {
        // Exit retires signal authority, but stdout/stderr can still contain unread bytes.
        reaped = true;
        // A prior stop can leave inherited pipes after its only timeout/abort callback.
        if (timed_out || signal.aborted) close_pipes();
      });
      child.once('close', (code) => {
        cleanup();
        if (signal.aborted) {
          reject(signal.reason);
          return;
        }
        resolve(
          timed_out
            ? {
                exit_code: -1,
                standard_output: '',
                standard_error: `${argv[0]} did not answer within ${options.timeout_seconds}s`,
              }
            : {
                exit_code: code ?? -1,
                standard_output: Buffer.concat(output).toString('utf8'),
                standard_error: Buffer.concat(error).toString('utf8'),
              },
        );
      });
    });
    this.pending.add(operation);
    void operation.then(
      () => this.pending.delete(operation),
      () => this.pending.delete(operation),
    );
    return operation;
  }
  async shutdown(): Promise<void> {
    this.controller.abort(new Error('Backend commands stopped at shutdown'));
    this.children.seal();
    await Promise.all([Promise.allSettled([...this.pending]), this.children.settled()]);
  }
}
