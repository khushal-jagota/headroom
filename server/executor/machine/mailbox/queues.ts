/** Native work belongs to the runner. These queues own ordering and durable retries. */
import { constants } from 'node:os';
import * as protocol from '../../protocol.ts';
import type { CommandResult, MailboxCommand } from '../../wire.generated.ts';
import type { StopOptions } from '../../../lifecycle/contracts.ts';
import { ServerLifecycleError } from '../../../lifecycle/contracts.ts';
import { OUTBOX_RETRY_INITIAL_SECONDS, OUTBOX_RETRY_MAX_SECONDS } from '../configuration.ts';
import { mailbox_failure as failure_name } from './diagnostics.ts';
import type { CanonicalCatalogResult, QueueDependencies } from './contracts.ts';
import { MailboxLifetime, MailboxCleanupFailure } from './lifetime.ts';
import { MailboxRunCancelled } from './contracts.ts';
function storage_error(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return (
    typeof code === 'string' && (code.startsWith('SQLITE_') || Object.hasOwn(constants.errno, code))
  );
}
export class MachineCommandQueues {
  private readonly dependencies: QueueDependencies;
  private readonly lifetime: MailboxLifetime;
  private readonly invocation = new AbortController();
  private readonly queues = new Map<string, MailboxCommand[]>();
  private replaying: Promise<void> | undefined;
  private replay_pending = false;
  constructor(dependencies: QueueDependencies) {
    this.dependencies = dependencies;
    this.lifetime = new MailboxLifetime(dependencies.on_failure);
  }
  submit(command: MailboxCommand): void {
    this.lifetime.assert_admission();
    const child = command.child_command;
    if (command.command_run_request != null || command.command_run_stop_request != null) {
      void this.lifetime.own(() => this.command_run(command));
      return;
    }
    if (child == null) {
      void this.lifetime.own(() => this.model_list(command));
      return;
    }
    if (child.operation === 'stop') {
      void this.lifetime.own(() => this.child_command(command));
      return;
    }
    const queue = this.queues.get(child.child.child_id);
    if (queue) {
      queue.push(command);
      return;
    }
    const created = [command];
    this.queues.set(child.child.child_id, created);
    void this.lifetime.own(async () => {
      try {
        while (this.lifetime.alive && created.length) {
          await this.child_command(created[0]!);
          created.shift();
        }
      } finally {
        if (this.queues.get(child.child.child_id) === created)
          this.queues.delete(child.child.child_id);
      }
    });
  }
  republish(): Promise<void> {
    this.lifetime.assert_admission();
    this.replay_pending = true;
    if (!this.replaying) {
      const task = this.lifetime.own(async () => {
        while (this.lifetime.alive && this.replay_pending) {
          this.replay_pending = false;
          await this.replay();
        }
      });
      this.replaying = task;
      const finished = () => {
        if (this.replaying === task) this.replaying = undefined;
        if (this.lifetime.alive && this.replay_pending) void this.republish();
      };
      void task.then(finished, finished);
    }
    return this.replaying;
  }
  private async replay(): Promise<void> {
    let delay = OUTBOX_RETRY_INITIAL_SECONDS;
    while (this.lifetime.alive) {
      try {
        const cursor = await this.dependencies.journal.unpublished();
        let snapshot_error: unknown,
          snapshot_failed = false;
        try {
          for await (const row of cursor) {
            if (!this.lifetime.alive) return;
            let publish_error: unknown,
              publish_failed = false;
            try {
              await this.dependencies.runner.publish_owed_outputs(row.command, row.result);
            } catch (error) {
              publish_error = error;
              publish_failed = true;
              throw error;
            } finally {
              const closed = await Promise.allSettled([row.command.close(), row.result.close()]);
              const errors = closed.flatMap((value) =>
                value.status === 'rejected' ? [value.reason] : [],
              );
              if (errors.length)
                throw new MailboxCleanupFailure(
                  publish_failed ? [publish_error, ...errors] : errors,
                  'Owed-output reader cleanup failed.',
                );
            }
          }
        } catch (error) {
          snapshot_error = error;
          snapshot_failed = true;
          throw error;
        } finally {
          try {
            await cursor.close();
          } catch (error) {
            throw new MailboxCleanupFailure(
              snapshot_failed ? [snapshot_error, error] : [error],
              'Owed-output cursor cleanup failed.',
            );
          }
        }
        this.dependencies.result_finished();
        return;
      } catch (error) {
        if (error instanceof MailboxCleanupFailure || !this.lifetime.alive) throw error;
        this.dependencies.journal.assert_healthy();
        console.warn('Owed command output was not published:', failure_name(error));
        await this.lifetime.pause(delay);
        delay = Math.min(delay * 2, OUTBOX_RETRY_MAX_SECONDS);
      }
    }
  }
  private async child_command(command: MailboxCommand): Promise<void> {
    let delay = OUTBOX_RETRY_INITIAL_SECONDS;
    while (this.lifetime.alive) {
      try {
        await this.dependencies.runner.run(command.child_command!, this.invocation.signal);
        this.dependencies.result_finished();
        return;
      } catch (error) {
        if (this.invocation.signal.aborted) {
          console.debug(
            `Mac command canceled during stop command=${command.command_id}:`,
            failure_name(error),
          );
          return;
        }
        if (!this.lifetime.alive) throw error;
        this.dependencies.journal.assert_healthy();
        console.warn(
          `Command result was not recorded command=${command.command_id}:`,
          failure_name(error),
        );
        await this.lifetime.pause(delay);
        delay = Math.min(delay * 2, OUTBOX_RETRY_MAX_SECONDS);
      }
    }
  }
  /**
   * A run's result travels through the outbox, so its mailbox answer is empty. The journal owes
   * the run's result before the run starts, so a restart at any point still reports it.
   */
  private async command_run(command: MailboxCommand): Promise<void> {
    const { runner, journal } = this.dependencies;
    const request = command.command_run_request;
    const runs = runner.command_runs;
    const run =
      request != null && runs && !runner.admission_stopped
        ? runs.admit(command.command_id, request)
        : null;
    const empty: CommandResult = {
      command_id: command.command_id,
      child_outcome: null,
      model_list: null,
    };
    const body = Buffer.from(JSON.stringify(protocol.encode_value(empty, 'CommandResult')));
    let delay = OUTBOX_RETRY_INITIAL_SECONDS;
    let recorded = false;
    try {
      while (true) {
        try {
          await journal.finish(command.command_id, body, request != null);
          recorded = true;
          break;
        } catch (error) {
          if (!this.lifetime.alive) throw error;
          journal.assert_healthy();
          if (!storage_error(error)) throw error;
          console.warn('Command run result was not recorded:', failure_name(error));
          await this.lifetime.pause(delay);
          if (!this.lifetime.alive) return;
          delay = Math.min(delay * 2, OUTBOX_RETRY_MAX_SECONDS);
        }
      }
    } finally {
      // The journal's recovery reports a run whose entry did not finish.
      if (!recorded && run !== null) runs!.abandon(run);
    }
    if (run !== null) runs!.begin(run);
    else if (command.command_run_stop_request != null) runs?.stop(command.command_run_stop_request);
    else if (request != null && runs) {
      // Machine code is stopping or updating and takes no new work. The run ends now. If this
      // fails, the result stays owed and the next replay reports it.
      await runs
        .replay(
          command.command_id,
          request,
          'Machine code was stopping or updating, so it did not start the command.',
        )
        .catch((error: unknown) =>
          console.warn('Command run result was not published:', failure_name(error)),
        );
    }
    this.dependencies.result_finished();
  }
  private async model_list(command: MailboxCommand): Promise<void> {
    let snapshot: CanonicalCatalogResult | undefined;
    let work_move_result: CommandResult['work_move_result'];
    let preview_result: CommandResult['preview_result'];
    let finished = false;
    let primary: unknown,
      failed = false;
    const { runner, catalog, journal } = this.dependencies;
    try {
      if (!runner.admission_stopped) {
        try {
          if (command.preview_request != null) {
            preview_result = (await this.dependencies.previews?.register(
              command.preview_request,
            )) ?? { error: 'Machine code does not support previews.' };
          } else if (command.work_move_request != null) {
            work_move_result = (await runner.inspect_work_move?.(command.work_move_request)) ?? {
              proof: null,
              error: 'Machine code does not support work moves.',
            };
          } else
            snapshot =
              command.backend_request != null
                ? await catalog.backend_result?.(command.command_id, command.backend_request)
                : await catalog.read_result(command.command_id, command.model_list_request!);
        } catch (error) {
          if (error instanceof ServerLifecycleError) throw error;
          console.warn('Model list read failed:', failure_name(error));
        }
      }
      const empty: CommandResult = {
        command_id: command.command_id,
        child_outcome: null,
        model_list: null,
        ...(work_move_result === undefined ? {} : { work_move_result }),
        ...(preview_result === undefined ? {} : { preview_result }),
      };
      const fallback =
        snapshot === undefined
          ? Buffer.from(JSON.stringify(protocol.encode_value(empty, 'CommandResult')))
          : undefined;
      let delay = OUTBOX_RETRY_INITIAL_SECONDS;
      // The complete task was admitted before the catalog call. Its first result
      // write remains allowed if shutdown starts during that already-owned call.
      while (true) {
        try {
          if (snapshot)
            await journal.finish_stream(command.command_id, await snapshot.open(), false);
          else await journal.finish(command.command_id, fallback!, false);
          finished = true;
          break;
        } catch (error) {
          if (!this.lifetime.alive) throw error;
          journal.assert_healthy();
          if (!storage_error(error)) throw error;
          console.warn('Model list result was not recorded:', failure_name(error));
          await this.lifetime.pause(delay);
          if (!this.lifetime.alive) return;
          delay = Math.min(delay * 2, OUTBOX_RETRY_MAX_SECONDS);
        }
      }
    } catch (error) {
      primary = error;
      failed = true;
      throw error;
    } finally {
      try {
        await snapshot?.close();
      } catch (error) {
        throw new MailboxCleanupFailure(
          failed ? [primary, error] : [error],
          'Catalog result cleanup failed.',
        );
      }
    }
    if (finished) this.dependencies.result_finished();
  }
  stop(options: StopOptions): Promise<void> {
    this.queues.clear();
    this.replay_pending = false;
    this.lifetime.seal();
    this.invocation.abort(new MailboxRunCancelled(options));
    return this.lifetime.stop(options);
  }
  settled(): Promise<void> {
    return this.lifetime.settled();
  }
}
