import {
  BACKGROUND_COMMAND_IDLE_MS,
  BACKGROUND_OUTPUT_SAMPLE_MS,
} from './background_command_configuration.ts';

interface Command {
  timer?: NodeJS.Timeout;
  last_progress: number;
  stopping: boolean;
  stop: () => Promise<void>;
  output_bytes?: () => Promise<number>;
}

/** Owned by one Worker driver. Only a native ending can settle a task. */
export class BackgroundCommands {
  private readonly commands = new Map<string, Command>();
  private turn_active = false;

  set_turn_active(active: boolean): void {
    if (this.turn_active === active) return;
    this.turn_active = active;
    for (const command of this.commands.values()) {
      clearTimeout(command.timer);
      delete command.timer;
      if (!active) this.start_clock(command);
    }
  }

  watch(id: string, stop: () => Promise<void>, output_bytes?: () => Promise<number>): void {
    if (this.commands.has(id)) return;
    const command: Command = { last_progress: 0, stopping: false, stop, output_bytes };
    this.commands.set(id, command);
    if (!this.turn_active) this.start_clock(command);
  }

  private start_clock(command: Command): void {
    command.stopping = false;
    command.last_progress = performance.now();
    let bytes: number | undefined;
    const schedule = (delay: number, run: (timer: NodeJS.Timeout) => Promise<void> = check) => {
      const timer = setTimeout(() => void run(timer), delay).unref();
      command.timer = timer;
    };
    const check = async (timer: NodeJS.Timeout) => {
      // A new turn or a native ending also invalidates a sample already in flight.
      if (command.output_bytes) {
        const size = await command.output_bytes().catch(() => undefined);
        if (command.timer !== timer) return;
        if (size !== undefined) {
          if (bytes !== undefined && bytes !== size) command.last_progress = performance.now();
          bytes = size;
        }
      }
      const left = command.last_progress + BACKGROUND_COMMAND_IDLE_MS - performance.now();
      if (left > 0) {
        schedule(command.output_bytes ? Math.min(left, BACKGROUND_OUTPUT_SAMPLE_MS) : left);
        return;
      }
      await request_stop(timer);
    };
    const request_stop = async (timer: NodeJS.Timeout) => {
      command.stopping = true;
      try {
        await command.stop();
      } catch {
        command.stopping = false;
        if (command.timer !== timer) return;
        console.warn(
          'The backend did not confirm the background command stop. The task is still live.',
        );
      }
      // An accepted stop can leave a shell in the backend's live task list.
      if (command.timer === timer)
        schedule(BACKGROUND_OUTPUT_SAMPLE_MS, command.stopping ? request_stop : check);
    };
    schedule(command.output_bytes ? 0 : BACKGROUND_COMMAND_IDLE_MS);
  }

  progress(id: string): void {
    const command = this.commands.get(id);
    if (command) command.last_progress = performance.now();
  }

  stopping(id: string): boolean {
    return this.commands.get(id)?.stopping === true;
  }

  finish(id: string, status: string): string {
    const command = this.commands.get(id);
    if (!command) return status;
    clearTimeout(command.timer);
    delete command.timer;
    this.commands.delete(id);
    return command.stopping && ['stopped', 'killed', 'unreported'].includes(status)
      ? 'timed_out'
      : status;
  }

  clear(): void {
    for (const id of this.commands.keys()) this.finish(id, 'stopped');
    this.turn_active = false;
  }
}
