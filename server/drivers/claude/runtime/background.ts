import {
  BackgroundTaskEnded,
  BackgroundTaskStarted,
  type BackendEventSink,
} from '../../../conversation/backends/contracts.ts';
import { BackgroundCommands } from '../../core/background_commands.ts';
import { is_record } from '../../../core/records.ts';
import type { ClaudeSdkClient, ClaudeSdkMessage } from './query_contracts.ts';

interface Task {
  task_id: string;
  run_id?: string;
  task_description: string;
  tool_call_id?: string;
  agent: boolean;
  listed: boolean;
  reported: boolean;
  status?: string;
  notified?: boolean;
}

function run_id(frame: Record<string, unknown>) {
  return typeof frame.run_id === 'string' ? frame.run_id : undefined;
}

/** Claude sends the launch, the live list and the result independently. Only a
 * list that included this run can later report its disappearance. */
export class ClaudeBackground {
  readonly commands = new BackgroundCommands();
  private readonly live = new Map<string, Task>();
  private readonly foreground = new Map<string, Task>();
  private readonly seen_lists = new Set<string>();
  private readonly ended = new Map<string, Task>();
  private readonly sink: BackendEventSink;

  constructor(sink: BackendEventSink) {
    this.sink = sink;
  }

  forget_background_tasks(): void {
    this.commands.clear();
    this.live.clear();
    this.ended.clear();
    this.foreground.clear();
    this.seen_lists.clear();
  }

  private match(message: ClaudeSdkMessage) {
    const id = String(message.task_id);
    const task = this.live.get(id) ?? this.ended.get(id);
    return task && (!task.run_id || task.run_id === run_id(message)) ? task : undefined;
  }

  agent_turn_reason(message: ClaudeSdkMessage): string | null {
    if (message.type !== 'system' || message.subtype !== 'task_notification') return null;
    const task = this.match(message);
    if (!task || task.notified) return null;
    return `Background task "${task.task_description}" ${String(message.status)}`;
  }

  private async report(task: Task) {
    if (task.reported) return;
    task.reported = true;
    await this.sink.report(null, new BackgroundTaskStarted(task));
  }

  async flush_background_starts() {
    this.foreground.clear();
    for (const task of this.live.values()) if (!task.reported) await this.report(task);
  }

  private async finish(task: Task, fallback: string) {
    await this.report(task);
    this.live.delete(task.task_id);
    if (task.agent && fallback !== 'ambient') this.ended.set(task.task_id, task);
    await this.report_end(task, this.commands.finish(task.task_id, task.status ?? fallback));
  }

  private async report_end(task: Task, status: string) {
    await this.sink.report(
      null,
      new BackgroundTaskEnded({
        task_id: task.task_id,
        run_id: task.run_id,
        task_status: status,
      }),
    );
  }

  private async start(frame: Record<string, unknown>, listed: boolean, defer: boolean) {
    const { task_id, description } = frame;
    if (typeof task_id !== 'string' || typeof description !== 'string') return;
    const agent = frame.task_type === 'local_agent';
    const run = agent ? run_id(frame) : undefined;
    const last = this.ended.get(task_id);
    // Run ids for the same Claude task sort in launch order.
    if (last && (!run || (last.run_id && run <= last.run_id))) return;
    let task = this.live.get(task_id);
    if (task?.run_id && task.run_id !== run) {
      if (!run || run < task.run_id) return;
      await this.finish(task, 'unreported');
      task = undefined;
    }
    const pending = this.foreground.get(task_id);
    if (pending && pending.run_id !== run) {
      if (!run || (pending.run_id && run < pending.run_id)) return;
      this.foreground.delete(task_id);
    }
    if (!task && pending && pending.run_id === run) {
      this.foreground.delete(task_id);
      task = pending;
      this.live.set(task_id, task);
    }
    if (!task) {
      task = {
        task_id,
        run_id: run,
        task_description: description,
        agent,
        listed: false,
        reported: false,
      };
      if (!listed && frame.is_backgrounded !== true) {
        if (typeof frame.tool_use_id === 'string') task.tool_call_id = frame.tool_use_id;
        this.foreground.set(task_id, task);
        return;
      }
      this.live.set(task_id, task);
    }
    if (listed) task.listed = true;
    else if (typeof frame.tool_use_id === 'string' && !task.tool_call_id) {
      // If the turn ended before the link arrived, publish the enriched start.
      // Its run identity replaces the provisional row from the list.
      task.tool_call_id = frame.tool_use_id;
      task.reported = false;
    }
    // A list can precede task_started. While Claude launches an Agent the
    // tool already represents that work. Wait for its exact link or turn end.
    if (!(listed && task.agent && defer && !task.tool_call_id)) await this.report(task);
  }

  async take_background(
    message: ClaudeSdkMessage,
    client?: Pick<ClaudeSdkClient, 'stop_task' | 'task_output_bytes'>,
    launching = false,
  ): Promise<boolean> {
    if (message.type !== 'system') return false;
    if (message.subtype === 'task_notification' || message.subtype === 'task_updated') {
      const patch = message.patch;
      const status =
        message.subtype === 'task_updated' && is_record(patch) ? patch.status : message.status;
      const pending = this.foreground.get(String(message.task_id));
      if (pending && pending.run_id === run_id(message)) {
        if (is_record(patch) && patch.is_backgrounded === true) {
          this.foreground.delete(pending.task_id);
          this.live.set(pending.task_id, pending);
          await this.report(pending);
        } else if (message.subtype === 'task_notification') this.foreground.delete(pending.task_id);
      }
      const task = this.match(message);
      if (
        task &&
        !task.notified &&
        (message.subtype === 'task_notification' || this.live.has(task.task_id)) &&
        typeof status === 'string' &&
        ['completed', 'failed', 'stopped', 'killed'].includes(status)
      ) {
        const previous = task.status;
        task.status = status;
        if (message.subtype === 'task_notification' && task.agent) {
          task.notified = true;
          if (this.live.has(task.task_id)) await this.finish(task, status);
          // The list can remove the task before Claude supplies the outcome.
          else if (task.run_id && previous !== status) await this.report_end(task, status);
        }
      }
      return true;
    }
    if (message.subtype === 'task_progress' && typeof message.task_id === 'string')
      this.commands.progress(message.task_id);
    if (message.subtype === 'task_started') {
      if (message.task_type === 'local_agent' && !message.ambient)
        await this.start(message, false, false);
      return true;
    }
    if (message.subtype !== 'background_tasks_changed') return false;
    // An empty snapshot has no run id. A replay still carries the original UUID.
    if (typeof message.uuid === 'string') {
      if (this.seen_lists.has(message.uuid)) return true;
      this.seen_lists.add(message.uuid);
    }
    const present = new Set<string>();
    let stale = false;
    const ambient = new Set<string>();
    for (const task of Array.isArray(message.tasks) ? message.tasks : []) {
      if (
        !is_record(task) ||
        typeof task.task_id !== 'string' ||
        typeof task.description !== 'string'
      )
        continue;
      const id = task.task_id;
      present.add(id);
      const latest = this.live.get(id) ?? this.ended.get(id);
      const run = run_id(task);
      if (
        latest?.run_id &&
        (!run || run < latest.run_id || (run === latest.run_id && latest.notified))
      )
        stale = true;
      if (task.ambient === true) {
        const current = this.live.get(id);
        if (current && (!current.agent || current.run_id === run_id(task))) ambient.add(id);
        continue;
      }
      await this.start(task, true, launching);
      if (client && task.task_type === 'local_bash') {
        this.commands.watch(
          id,
          () => client.stop_task(id),
          () => client.task_output_bytes(id),
        );
      }
    }
    for (const task of this.live.values()) {
      if (ambient.has(task.task_id)) await this.finish(task, 'ambient');
      else if (task.listed && !present.has(task.task_id) && !(stale && task.agent))
        await this.finish(task, 'unreported');
    }
    return true;
  }
}
