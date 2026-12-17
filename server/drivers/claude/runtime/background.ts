import {
  BackgroundTaskEnded,
  BackgroundTaskStarted,
  type BackendEventSink,
} from '../../../conversation/backends/contracts.ts';
import { BackgroundCommands } from '../../core/background_commands.ts';
import { is_record } from '../../../core/records.ts';
import { CLAUDE_BACKGROUND_HISTORY_LIMIT } from './configuration.ts';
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

interface Notice {
  run_id?: string;
  status: string;
  tool_call_id?: string;
}

type Wake = (reason: string, task_id: string, run_id: string | null) => Promise<void>;

function remember<T>(history: Map<string, T>, key: string, value: T) {
  history.delete(key);
  history.set(key, value);
  if (history.size > CLAUDE_BACKGROUND_HISTORY_LIMIT) history.delete(history.keys().next().value!);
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
  // Both the first list and removal can precede task_started. Neither
  // creates an agent. Keep that evidence until the matching start arrives.
  private readonly before_start = new Map<string, { task_id: string; removed: boolean }>();
  private readonly seen_lists = new Map<string, true>();
  private readonly early = new Map<string, Notice>();
  private readonly ended = new Map<string, Task>();
  private readonly sink: BackendEventSink;
  private readonly wake: Wake;

  constructor(sink: BackendEventSink, wake: Wake) {
    this.wake = wake;
    this.sink = sink;
  }

  forget_background_tasks(): void {
    this.commands.clear();
    this.live.clear();
    this.ended.clear();
    this.foreground.clear();
    this.seen_lists.clear();
    this.before_start.clear();
    this.early.clear();
  }

  private match(message: ClaudeSdkMessage) {
    const id = String(message.task_id);
    const task = this.live.get(id) ?? this.ended.get(id);
    return task && (!task.run_id || task.run_id === run_id(message)) ? task : undefined;
  }

  private async notify(task: Task, notice: Notice) {
    if (task.notified) return;
    const previous = task.status;
    task.status = notice.status;
    if (task.agent) task.notified = true;
    await this.wake(
      `Background task "${task.task_description}" ${notice.status}`,
      task.task_id,
      notice.run_id ?? null,
    );
    // Shell commands need list removal even after a stop notice.
    if (!task.agent) return;
    if (this.live.has(task.task_id)) await this.finish(task, notice.status);
    else if (task.run_id && previous !== notice.status) await this.report_end(task, notice.status);
  }

  private async report(task: Task) {
    if (task.reported) return;
    task.reported = true;
    await this.sink.report(null, new BackgroundTaskStarted(task));
  }

  forget_foreground_tasks() {
    this.foreground.clear();
  }

  private async finish(task: Task, fallback: string) {
    this.live.delete(task.task_id);
    if (task.agent && fallback !== 'ambient') remember(this.ended, task.task_id, task);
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

  private async start(frame: Record<string, unknown>, listed: boolean) {
    const { task_id, description } = frame;
    if (typeof task_id !== 'string' || typeof description !== 'string') return;
    const agent = frame.task_type === 'local_agent';
    const run = agent ? run_id(frame) : undefined;
    let task = this.live.get(task_id);
    const pending = this.foreground.get(task_id);
    const last = this.ended.get(task_id);
    // SDKTaskStartedMessage.run_id and SDKBackgroundTasksChangedMessage.tasks[].run_id
    // guarantee plain string order for runs of one task only (Claude Agent SDK 0.3.334).
    if (last && (!run || (last.run_id && run <= last.run_id))) return;
    if (task?.run_id && task.run_id !== run) {
      if (!run || run < task.run_id) return;
      await this.finish(task, 'unreported');
      task = undefined;
    }
    if (pending && pending.run_id !== run) {
      if (!run || (pending.run_id && run < pending.run_id)) return;
      this.foreground.delete(task_id);
    }
    const key = JSON.stringify([task_id, run]);
    const prior = agent ? this.before_start.get(key) : undefined;
    if (prior) this.before_start.delete(key);
    task ??= this.foreground.get(task_id) ?? {
      task_id,
      run_id: run,
      task_description: description,
      agent,
      listed: listed || prior !== undefined,
      reported: false,
    };
    if (!listed && typeof frame.tool_use_id === 'string' && !task.tool_call_id) {
      task.tool_call_id = frame.tool_use_id;
      task.reported = false;
    }
    if (!task.listed && frame.is_backgrounded !== true && !this.live.has(task_id)) {
      this.foreground.set(task_id, task);
      return;
    }
    await this.promote(task);
    // A buffered terminal notice takes precedence over list removal.
    if (prior?.removed && this.live.get(task_id) === task) await this.finish(task, 'unreported');
  }

  private async promote(task: Task) {
    this.foreground.delete(task.task_id);
    this.live.set(task.task_id, task);
    const key = JSON.stringify([task.task_id, task.run_id]);
    const notice = task.agent ? this.early.get(key) : undefined;
    if (notice) {
      this.early.delete(key);
      task.tool_call_id ??= notice.tool_call_id;
    }
    await this.report(task);
    if (notice) await this.notify(task, notice);
  }

  async take_background(
    message: ClaudeSdkMessage,
    client?: Pick<ClaudeSdkClient, 'stop_task' | 'task_output_bytes'>,
  ): Promise<boolean> {
    if (message.type !== 'system') return false;
    if (message.subtype === 'task_notification' || message.subtype === 'task_updated') {
      const patch = message.patch;
      const status =
        message.subtype === 'task_updated' && is_record(patch) ? patch.status : message.status;
      const pending = this.foreground.get(String(message.task_id));
      if (pending && pending.run_id === run_id(message)) {
        if (is_record(patch) && patch.is_backgrounded === true) {
          await this.promote(pending);
        } else if (message.subtype === 'task_notification') this.foreground.delete(pending.task_id);
      }
      if (
        typeof status !== 'string' ||
        !['completed', 'failed', 'stopped', 'killed'].includes(status) ||
        typeof message.task_id !== 'string'
      )
        return true;
      const task = this.match(message);
      if (message.subtype === 'task_updated') {
        if (task && this.live.has(task.task_id)) task.status = status;
        return true;
      }
      const notice = {
        status,
        run_id: run_id(message),
        tool_call_id: typeof message.tool_use_id === 'string' ? message.tool_use_id : undefined,
      };
      if (task) await this.notify(task, notice);
      else if ((!pending || pending.run_id !== notice.run_id) && !message.ambient) {
        // Never wake on an unknown task. The matching background start supplies
        // its type and description; nested and stale notices alone do nothing.
        const key = JSON.stringify([message.task_id, notice.run_id]);
        if (!this.early.has(key)) remember(this.early, key, notice);
      }
      return true;
    }
    if (message.subtype === 'task_progress' && typeof message.task_id === 'string')
      this.commands.progress(message.task_id);
    if (message.subtype === 'task_started') {
      if (message.task_type === 'local_agent' && !message.ambient) await this.start(message, false);
      return true;
    }
    if (message.subtype !== 'background_tasks_changed') return false;
    // An empty snapshot has no run id. A replay still carries the original UUID.
    if (typeof message.uuid === 'string') {
      if (this.seen_lists.has(message.uuid)) return true;
      remember(this.seen_lists, message.uuid, true);
    }
    const present = new Set<string>();
    const ambient = new Set<string>();
    for (const task of Array.isArray(message.tasks) ? message.tasks : []) {
      if (
        !is_record(task) ||
        typeof task.task_id !== 'string' ||
        typeof task.description !== 'string'
      )
        continue;
      const id = task.task_id;
      // Even an older run in this slot protects this task from removal.
      // It says nothing about other tasks omitted from the snapshot.
      present.add(id);
      if (task.ambient === true) {
        const current = this.live.get(id);
        if (current && (!current.agent || current.run_id === run_id(task))) ambient.add(id);
        continue;
      }
      if (task.task_type === 'local_agent') {
        const run = run_id(task);
        const known = this.live.get(id) ?? this.foreground.get(id);
        if (!known?.agent || known.run_id !== run) {
          const key = JSON.stringify([id, run]);
          // A fresh list supersedes any omission before the start.
          remember(this.before_start, key, { task_id: id, removed: false });
          continue;
        }
        known.listed = true;
        if (this.foreground.has(id)) await this.promote(known);
        continue;
      }
      // Older lists can omit the type. Only an explicit local_bash gets a clock.
      await this.start(task, true);
      if (client && task.task_type === 'local_bash') {
        this.commands.watch(
          id,
          () => client.stop_task(id),
          () => client.task_output_bytes(id),
        );
      }
    }
    for (const prior of this.before_start.values()) {
      if (!present.has(prior.task_id)) prior.removed = true;
    }
    for (const task of this.live.values()) {
      if (ambient.has(task.task_id)) await this.finish(task, 'ambient');
      else if (task.listed && !present.has(task.task_id)) await this.finish(task, 'unreported');
    }
    return true;
  }
}
