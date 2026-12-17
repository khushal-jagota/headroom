import {
  BACKGROUND_COMMAND_IDLE_MS,
  BACKGROUND_OUTPUT_SAMPLE_MS,
} from './background_command_configuration.ts';

interface Command {
  timer?: NodeJS.Timeout;
  last_progress: number;
  stopping: boolean;
}

/** Owned by one Worker driver. Only a native ending can settle a task. */
export class BackgroundCommands {
  private readonly commands = new Map<string, Command>();

  watch(id: string, stop: () => Promise<void>, output_bytes?: () => Promise<number>): void {
    if (this.commands.has(id)) return;
    const command: Command = {
      last_progress: performance.now(),
      stopping: false,
    };
    this.commands.set(id, command);
    let bytes: number | undefined;
    const current = () => this.commands.get(id) === command;
    const schedule = (delay: number) => {
      command.timer = setTimeout(() => void check(), delay).unref();
    };
    const check = async () => {
      if (output_bytes) {
        // A missing sample is not progress. Retain the last known size for the next check.
        const size = await output_bytes().catch(() => undefined);
        if (!current()) return;
        if (size !== undefined) {
          if (bytes !== undefined && bytes !== size) this.progress(id);
          bytes = size;
        }
      }
      const left = command.last_progress + BACKGROUND_COMMAND_IDLE_MS - performance.now();
      if (left > 0) {
        schedule(output_bytes ? Math.min(left, BACKGROUND_OUTPUT_SAMPLE_MS) : left);
        return;
      }
      command.stopping = true;
      try {
        await stop();
      } catch {
        if (!current()) return;
        command.stopping = false;
        console.warn(
          'The backend did not confirm the background command stop. The task is still live.',
        );
        schedule(BACKGROUND_OUTPUT_SAMPLE_MS);
      }
    };
    if (output_bytes) void check();
    else schedule(BACKGROUND_COMMAND_IDLE_MS);
  }

  progress(id: string): void {
    const command = this.commands.get(id);
    if (command) command.last_progress = performance.now();
  }

  finish(id: string, status: string): string {
    const command = this.commands.get(id);
    clearTimeout(command?.timer);
    this.commands.delete(id);
    return command?.stopping && status !== 'completed' && status !== 'ambient'
      ? 'timed_out'
      : status;
  }

  clear(): void {
    for (const command of this.commands.values()) clearTimeout(command.timer);
    this.commands.clear();
  }
}
