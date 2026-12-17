import { setup } from '../../../tests/conversation_core_fixture.ts';
import { attachment_cases, attachment_inputs } from '../../testing/attachment_inputs.ts';
import { parse_safety_refusal } from '../../../conversation/safety_refusal.ts';
import { encode_backend_event, decode_event_arguments } from '../../../executor/backend_events.ts';
import { CommandReplyReported } from '../../../conversation/backends/contracts.ts';
import { readFileSync } from 'node:fs';
import { parse_backend_instance_id } from '../../core/identity.ts';
/** A terminal reader failure must not prevent cleanup of its exact injected client. */
import { OneShotChildren } from '../../../lifecycle/one_shot_children.ts';
import { ChildProcesses } from '../../../lifecycle/owned_processes.ts';
import { expect, it, vi } from 'vitest';
import { ResolvedConversationStart } from '../../../conversation/contracts.ts';
import {
  AgentMessageCompleted,
  BackgroundTaskStarted,
  BackgroundTaskEnded,
  BackendStreamEnded,
  BackendSteerAccepted,
  BackendSpawnFailed,
  BackendInitializationTimeout,
  NeedsRebind,
  PromptWriteFailed,
  SessionLoadFailed,
  TokenUsageReported,
  TurnEnded,
  SystemNoticeReported,
  ToolCallStarted,
  NativeTimersReported,
} from '../../../conversation/backends/contracts.ts';
import { text_message_content } from '../../../conversation/message_content.ts';
import { ClaudeAgentSdkBackendChild } from './adapter.ts';
import type { ClaudeSdkClient, ClaudeSdkMessage, ClaudeSdkOptions } from './query_contracts.ts';
import { Deferred } from '../../../core/deferred.ts';
import { uncontained_worker_supervision } from '../../testing/uncontained_supervision.ts';
import { ClaudeBackground } from './background.ts';
import {
  CLAUDE_BACKGROUND_HISTORY_LIMIT,
  CLAUDE_CANCEL_SETTLEMENT_TIMEOUT_SECONDS,
} from './configuration.ts';

it('clears a failed reader and disconnects once across repeated stop calls', async () => {
  const next = new Deferred<IteratorResult<ClaudeSdkMessage>>();
  const failedReport = new Deferred<void>();
  const failure = Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
  const disconnect = vi.fn(async (_options?: { deadline: number }) => {});
  const native_settled = new Deferred<void>();
  const client: ClaudeSdkClient = {
    connect: async () => {},
    get_server_info: async () => null,
    query: async () => {},
    receive_messages: () => ({ [Symbol.asyncIterator]: () => ({ next: () => next.promise }) }),
    watch_user_message: () => {},
    forget_user_message: () => {},
    wait_for_user_message_admission: async () => null,
    user_message_uuids_for_result: () => new Set(),
    user_message_is_settled: () => true,
    wait_for_user_message_settlement: async () => {},
    interrupt_and_cancel_queued: async () => [new Set(), new Set()],
    interrupt_running_command: async () => {},
    stop_task: async () => {},
    task_output_bytes: async () => 0,
    apply_reasoning_effort: async () => {},
    disconnect,
    settled: () => native_settled.promise,
  };
  const start = new ResolvedConversationStart({
    conversation_id: 'failed-reader',
    backend_key: parse_backend_instance_id('claude'),
    model: 'haiku',
    reasoning_effort: 'low',
    role_materials: null,
    workspace_folder: '/synthetic/workspace',
    workspace_path_policy: 'absolute',
    access: 'full',
  });
  const child_processes = new ChildProcesses();
  const one_shot_children = new OneShotChildren(child_processes);
  const child = new ClaudeAgentSdkBackendChild({
    child_processes,
    worker_supervision: uncontained_worker_supervision(one_shot_children),
    one_shot_children,
    launch: { claude_executable: '/synthetic/claude' },
    resolved_start: start,
    client_factory: () => client,
    event_sink: {
      report: async (_turn, event) => {
        if (event instanceof BackendStreamEnded) {
          failedReport.resolve();
          throw failure;
        }
      },
    },
    message_files: {
      keep: async () => {
        throw new Error('No message file belongs to this check');
      },
      read: async () => new Uint8Array(),
      media_type_of: async () => null,
      path_of: () => '/synthetic/unused',
    },
  });
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await child.start(start, { vendor_session_cursor: null });
    next.resolve({ value: undefined, done: true });
    await failedReport.promise;
    const options = { deadline: performance.now() / 1000 + 2 };
    await child.detach(options);
    await child.stop();
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledWith(options);
    let actually_settled = false;
    const joined = child.settled().then(() => {
      actually_settled = true;
    });
    await Promise.resolve();
    expect(actually_settled).toBe(false);
    native_settled.resolve();
    await joined;
    expect(logged).toHaveBeenCalledExactlyOnceWith(
      'conversation failed-reader: Claude message reader failed during cleanup',
      failure,
    );
  } finally {
    native_settled.resolve();
    logged.mockRestore();
  }
});

// A native initialization timeout precedes prompt delivery, even on resume. Other
// connect failures retain their ordinary spawn/session classification.
it('classifies only the native SDK initialization-timeout discriminator before resume failures', async () => {
  const start = new ResolvedConversationStart({
    conversation_id: 'initialize-retry',
    backend_key: parse_backend_instance_id('claude'),
    model: 'haiku',
    reasoning_effort: null,
    role_materials: null,
    workspace_folder: '/synthetic/workspace',
    workspace_path_policy: 'absolute',
    access: 'full',
  });
  const unexpected = async (): Promise<never> => {
    throw new Error('No prompt or stream before initialization');
  };
  for (const cursor of [null, 'retained-session']) {
    for (const tagged of [false, true]) {
      const error = new Error('Native initialization did not complete');
      if (tagged) Object.assign(error, { errorClass: 'initialize_timeout' });
      const disconnect = vi.fn(async () => {});
      const client: ClaudeSdkClient = {
        connect: async () => {
          throw error;
        },
        get_server_info: unexpected,
        query: unexpected,
        receive_messages: () => {
          throw new Error('No stream before initialization');
        },
        watch_user_message() {},
        forget_user_message() {},
        wait_for_user_message_admission: unexpected,
        user_message_uuids_for_result: () => new Set(),
        user_message_is_settled: () => true,
        wait_for_user_message_settlement: unexpected,
        interrupt_and_cancel_queued: unexpected,
        interrupt_running_command: unexpected,
        stop_task: unexpected,
        task_output_bytes: unexpected,
        apply_reasoning_effort: unexpected,
        disconnect,
        settled: async () => {},
      };
      const child_processes = new ChildProcesses();
      const one_shot_children = new OneShotChildren(child_processes);
      const child = new ClaudeAgentSdkBackendChild({
        child_processes,
        one_shot_children,
        worker_supervision: uncontained_worker_supervision(one_shot_children),
        launch: { claude_executable: '/synthetic/claude' },
        resolved_start: start,
        client_factory: () => client,
        event_sink: { report: unexpected },
        message_files: {
          keep: unexpected,
          read: unexpected,
          media_type_of: async () => null,
          path_of: () => '/synthetic/unused',
        },
      });
      await expect(child.start(start, { vendor_session_cursor: cursor })).rejects.toBeInstanceOf(
        tagged
          ? BackendInitializationTimeout
          : cursor === null
            ? BackendSpawnFailed
            : SessionLoadFailed,
      );
      await child.stop();
      expect(disconnect).toHaveBeenCalledOnce();
    }
  }
});

/** A started child on a client that admits every prompt and yields what the test delivers. */
async function live_child(
  conversation_id: string,
  options: {
    vendor_session_cursor?: string | null;
    client?: Partial<ClaudeSdkClient>;
    start_agent_turn?: import('../../../conversation/backends/contracts.ts').BackendEventSink['start_agent_turn'];
    report?: import('../../../conversation/backends/contracts.ts').BackendEventSink['report'];
    message_files?: import('../../../conversation/message_files.ts').ConversationMessageFiles;
    admits_native_timers?: boolean;
    worker?: boolean;
  } = {},
) {
  const delivered: IteratorResult<ClaudeSdkMessage>[] = [];
  let arrived = new Deferred<void>();
  const deliver = (result: IteratorResult<ClaudeSdkMessage>) => {
    delivered.push(result);
    arrived.resolve();
  };
  const client: ClaudeSdkClient = {
    connect: async () => {},
    get_server_info: async () => null,
    query: async () => {},
    receive_messages: () => ({
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          while (!delivered.length) {
            arrived = new Deferred<void>();
            await arrived.promise;
          }
          return delivered.shift()!;
        },
      }),
    }),
    watch_user_message: () => {},
    forget_user_message: () => {},
    wait_for_user_message_admission: async () => true,
    user_message_uuids_for_result: () => new Set(),
    user_message_is_settled: () => true,
    wait_for_user_message_settlement: async () => {},
    interrupt_and_cancel_queued: async () => [new Set(), new Set()],
    interrupt_running_command: async () => {},
    stop_task: async () => {},
    task_output_bytes: async () => 0,
    apply_reasoning_effort: async () => {},
    disconnect: async () => {},
    ...options.client,
  };
  const start = new ResolvedConversationStart({
    conversation_id,
    backend_key: parse_backend_instance_id('claude'),
    model: 'haiku',
    reasoning_effort: 'low',
    role_materials: options.worker
      ? {
          role_text: 'Worker',
          identity_environment_variables: [
            ['PLAN_ACTOR', 'worker'],
            ['PLAN_TICKET_ID', 'synthetic'],
          ],
        }
      : null,
    workspace_folder: '/synthetic/workspace',
    workspace_path_policy: 'absolute',
    access: 'full',
  });
  const turn_endings: TurnEnded[] = [];
  const reported: unknown[] = [];
  const stream_ended = new Deferred<void>();
  const child_processes = new ChildProcesses();
  const one_shot_children = new OneShotChildren(child_processes);
  let sdk_options!: ClaudeSdkOptions;
  const child = new ClaudeAgentSdkBackendChild({
    child_processes,
    one_shot_children,
    worker_supervision: uncontained_worker_supervision(one_shot_children),
    launch: { claude_executable: '/synthetic/claude' },
    resolved_start: start,
    client_factory: (value) => {
      sdk_options = value;
      return client;
    },
    event_sink: {
      start_agent_turn: options.start_agent_turn,
      admits_native_timers: () => options.admits_native_timers ?? false,
      report: async (turn, event) => {
        reported.push(event);
        await options.report?.(turn, event);
        if (event instanceof TurnEnded) turn_endings.push(event);
        if (event instanceof BackendStreamEnded) stream_ended.resolve();
      },
    },
    message_files: options.message_files ?? {
      keep: async () => {
        throw new Error('No message file belongs to this check');
      },
      read: async () => new Uint8Array(),
      media_type_of: async () => null,
      path_of: () => '/synthetic/unused',
    },
  });
  await child.start(start, { vendor_session_cursor: options.vendor_session_cursor ?? null });
  const content = text_message_content('hello');
  const prompt = (turn_number: number, reasoning_effort_change: string | null) =>
    child.write_prompt({ conversation_id, turn_number }, content, {
      sender_label: 'Owner',
      sender_content: content,
      mode: 'send_now',
      selection_change: { model: 'haiku', reasoning_effort: reasoning_effort_change },
    });
  return {
    child,
    can_use_tool: sdk_options.canUseTool!,
    hooks: sdk_options.hooks!,
    content,
    prompt,
    deliver,
    turn_endings,
    reported,
    stream_ended: stream_ended.promise,
  };
}

// Risk: a caller that writes without the core's selection check (the Mac runner, a replayed
// prompt) runs a turn on a model or effort the session never took.
it('applies a live effort change and refuses a change only a fresh child can carry', async () => {
  const apply_reasoning_effort = vi.fn(async (_level: string) => {});
  const { child, content, prompt } = await live_child('live-effort', {
    client: { apply_reasoning_effort },
  });
  await prompt(1, 'high');
  expect(apply_reasoning_effort).toHaveBeenCalledExactlyOnceWith('high');
  await prompt(2, 'high');
  expect(apply_reasoning_effort).toHaveBeenCalledTimes(1);
  await expect(prompt(3, null)).rejects.toBeInstanceOf(NeedsRebind);
  await expect(
    child.write_prompt({ conversation_id: 'live-effort', turn_number: 3 }, content, {
      sender_label: 'Owner',
      sender_content: content,
      mode: 'send_now',
      selection_change: { model: 'opus', reasoning_effort: 'high' },
    }),
  ).rejects.toBeInstanceOf(NeedsRebind);
  expect(apply_reasoning_effort).toHaveBeenCalledTimes(1);
  apply_reasoning_effort.mockRejectedValueOnce(new Error('control channel closed'));
  await expect(prompt(4, 'max')).rejects.toBeInstanceOf(PromptWriteFailed);
  // The failed apply broke the wire, so even an unchanged prompt needs a new child.
  await expect(prompt(5, 'high')).rejects.toMatchObject({ failed_child_recovery: true });
  await child.stop();
});

it('ends the turn broken when Claude answers under a session other than the one resumed', async () => {
  const { child, prompt, deliver, turn_endings } = await live_child('session-mismatch', {
    vendor_session_cursor: 'retained-session',
  });
  await prompt(1, 'low');
  deliver({
    value: {
      type: 'stream_event',
      uuid: 'event',
      session_id: 'substitute-session',
      event: { type: 'message_start' },
    },
    done: false,
  });
  await vi.waitFor(() => expect(turn_endings).toHaveLength(1));
  expect(turn_endings[0]).toMatchObject({ ending: 'failed', child_disposition: 'broken' });
  await child.stop();
});

it('ends the turn broken after a cancel that Claude never settles, ignoring its late result', async () => {
  const { child, prompt, deliver, turn_endings, stream_ended } =
    await live_child('cancel-unsettled');
  await prompt(1, 'low');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const cancelled = child.cancel_running_turn();
    const refused = expect(cancelled).rejects.toBeInstanceOf(PromptWriteFailed);
    await vi.advanceTimersByTimeAsync(CLAUDE_CANCEL_SETTLEMENT_TIMEOUT_SECONDS * 1000);
    await refused;
  } finally {
    vi.useRealTimers();
  }
  deliver({
    value: {
      type: 'result',
      subtype: 'success',
      duration_ms: 1,
      duration_api_ms: 1,
      is_error: false,
      num_turns: 1,
      session_id: null,
      terminal_reason: 'aborted_streaming',
    },
    done: false,
  });
  deliver({ value: undefined, done: true });
  await stream_ended;
  expect(turn_endings).toHaveLength(1);
  expect(turn_endings[0]).toMatchObject({ ending: 'failed', child_disposition: 'broken' });
  await child.stop();
});

/** A started child whose results name the prompts that the test says they name. */
async function child_with_named_results(
  conversation_id: string,
  client: Partial<ClaudeSdkClient> = {},
  worker = false,
) {
  const prompt_uuids: string[] = [];
  const named_by_result = new Map<string, ReadonlySet<string>>();
  const live = await live_child(conversation_id, {
    worker,
    client: {
      ...client,
      watch_user_message: (uuid) => void prompt_uuids.push(uuid),
      user_message_uuids_for_result: (uuid) => named_by_result.get(uuid ?? '') ?? new Set(),
    },
  });
  const result = (uuid: string, names: string[], fields: Record<string, unknown> = {}) => {
    named_by_result.set(uuid, new Set(names));
    live.deliver({
      value: {
        type: 'result',
        subtype: 'success',
        uuid,
        duration_ms: 1,
        duration_api_ms: 1,
        num_turns: 1,
        is_error: false,
        session_id: null,
        usage: { input_tokens: 0, output_tokens: 0 },
        ...fields,
      },
      done: false,
    });
  };
  return { ...live, prompt_uuids, result };
}

// The old mapper test could not see a new turn or a stop that Claude accepted without
// removing the task. Exercise both through the existing SDK client and native snapshots.
it('restarts shell clocks after a Worker turn and retries only a shell Claude still lists', async () => {
  const hour = 60 * 60 * 1000;
  const idle = { task_id: 'idle', description: 'Quiet', task_type: 'local_bash' };
  const active = { task_id: 'active', description: 'Busy', task_type: 'local_bash' };
  const agent = { task_id: 'agent', description: 'Other', task_type: 'local_agent' };
  const stop_task = vi.fn(async () => {});
  let size = 0;
  const task_output_bytes = async (id: string) => {
    if (id === 'idle' && size > 0) throw new Error('Output unavailable');
    return id === 'active' ? size : 0;
  };
  const state = await child_with_named_results(
    'shell-timeout',
    { stop_task, task_output_bytes },
    true,
  );
  const emit = (message: ClaudeSdkMessage) => state.deliver({ value: message, done: false });
  const snapshot = (tasks: unknown[]) =>
    emit({ type: 'system', subtype: 'background_tasks_changed', tasks });
  const ends = () => state.reported.filter((event) => event instanceof BackgroundTaskEnded);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  try {
    emit({
      type: 'system',
      subtype: 'task_started',
      task_id: 'not-live',
      description: 'Untracked',
      uuid: 'notice',
      session_id: null,
    });
    snapshot([idle, active, agent]);
    emit({
      ...agent,
      type: 'system',
      subtype: 'task_started',
      is_backgrounded: true,
      uuid: 'agent-start',
      session_id: null,
    });
    await vi.advanceTimersByTimeAsync(5 * hour);
    expect(state.reported.filter((event) => event instanceof BackgroundTaskStarted)).toEqual([
      new BackgroundTaskStarted({ task_id: 'idle', task_description: 'Quiet' }),
      new BackgroundTaskStarted({ task_id: 'active', task_description: 'Busy' }),
      new BackgroundTaskStarted({ task_id: 'agent', task_description: 'Other' }),
    ]);
    await state.prompt(1, 'low');
    await vi.advanceTimersByTimeAsync(7 * hour);
    expect(stop_task).not.toHaveBeenCalled();
    state.result('end', [state.prompt_uuids[0]!]);
    await vi.advanceTimersByTimeAsync(5 * hour);
    expect(stop_task).not.toHaveBeenCalled();
    size = 100;
    snapshot([idle, active, agent]);
    await vi.advanceTimersByTimeAsync(hour);
    expect(stop_task).toHaveBeenCalledExactlyOnceWith('idle');
    expect(ends()).toEqual([]);
    snapshot([idle, active, agent]);
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    expect(stop_task.mock.calls).toEqual([['idle'], ['idle']]);
    emit({ type: 'system', subtype: 'task_updated', task_id: 'idle', patch: { status: 'killed' } });
    snapshot([active, agent]);

    // The second shell eventually goes quiet too. Its accepted stop belongs to the old clock.
    await vi.advanceTimersByTimeAsync(5 * hour);
    expect(stop_task.mock.calls).toEqual([['idle'], ['idle'], ['active']]);
    await state.prompt(2, 'low');
    state.result('next-end', [state.prompt_uuids[1]!]);
    await vi.advanceTimersByTimeAsync(hour);
    emit({
      type: 'system',
      subtype: 'task_updated',
      task_id: 'active',
      patch: { status: 'killed' },
    });
    snapshot([{ ...agent, ambient: true }]);
    await vi.advanceTimersByTimeAsync(hour);
    expect(stop_task).toHaveBeenCalledTimes(3);
    expect(ends()).toEqual([
      new BackgroundTaskEnded({ task_id: 'idle', task_status: 'timed_out' }),
      new BackgroundTaskEnded({ task_id: 'active', task_status: 'killed' }),
      new BackgroundTaskEnded({ task_id: 'agent', task_status: 'ambient' }),
    ]);
  } finally {
    vi.useRealTimers();
    await state.child.stop();
  }
});

// Risk: after a restart killed background tasks, the resumed CLI answers its own task notice
// with an empty result after the Panels prompt is queued. That result ended the Panels turn,
// and the real answer then ran with no turn open, so Panels dropped it.
it('ends a resumed turn on the result for its prompt, not on the CLI result before it', async () => {
  const { child, prompt, deliver, turn_endings, reported, prompt_uuids, result } =
    await child_with_named_results('resume-own-turn');
  await prompt(1, 'low');
  const [prompt_uuid] = prompt_uuids;
  const frame = (value: ClaudeSdkMessage) => deliver({ value, done: false });
  frame({
    type: 'system',
    subtype: 'task_notification',
    task_id: 'killed',
    status: 'stopped',
    output_file: '/synthetic/killed.output',
    summary: 'Background command stopped',
    uuid: 'notice',
    session_id: null,
  });
  frame({ type: 'command_lifecycle', command_uuid: prompt_uuid, state: 'queued' });
  result('own-result', [], { usage: { input_tokens: 0, output_tokens: 0 }, num_turns: 0 });
  frame({ type: 'command_lifecycle', command_uuid: prompt_uuid, state: 'started' });
  frame({
    type: 'assistant',
    uuid: 'answer',
    session_id: null,
    parent_tool_use_id: null,
    message: { role: 'assistant', model: 'haiku', content: [{ type: 'text', text: 'Done.' }] },
  });
  result('prompt-result', [prompt_uuid!], { usage: { input_tokens: 7, output_tokens: 3 } });
  await vi.waitFor(() => expect(turn_endings).toHaveLength(1));
  expect(turn_endings[0]).toMatchObject({ ending: 'completed', error_summary: null });
  const relevant = reported.filter(
    (event) =>
      event instanceof AgentMessageCompleted ||
      event instanceof TokenUsageReported ||
      event instanceof TurnEnded,
  );
  expect(relevant.map((event) => (event as object).constructor)).toEqual([
    AgentMessageCompleted,
    TokenUsageReported,
    TurnEnded,
  ]);
  expect(relevant[1]).toMatchObject({ input_tokens: 7, output_tokens: 3 });
  await child.stop();
});

// Risk: an error result that names no prompt fails the turn while its prompt still runs. A real
// session failure must still fail the turn, through the end of the message stream.
it('keeps a turn open across an error result for no prompt, and fails it when the stream ends', async () => {
  const { child, prompt, deliver, turn_endings, reported, result, stream_ended } =
    await child_with_named_results('error-own-turn');
  await prompt(1, 'low');
  result('own-error', [], { subtype: 'error_during_execution', is_error: true });
  deliver({ value: undefined, done: true });
  await stream_ended;
  expect(turn_endings).toHaveLength(1);
  expect(turn_endings[0]).toMatchObject({ ending: 'failed', child_disposition: 'broken' });
  expect(turn_endings[0]!.error_summary).toContain("the backend's message stream ended");
  expect(reported.some((event) => event instanceof TokenUsageReported)).toBe(false);
  await child.stop();
});

// Risk: a turn whose prompt has no id, or a cancelled turn, stops ending on a result that names no
// prompt. A steer into a compaction turn, or a cancel, would then leave the turn open.
it('ends a turn without a prompt id, and a cancelled turn, on a result that names no prompt', async () => {
  const { child, content, prompt, turn_endings, result } =
    await child_with_named_results('old-endings');
  const token = { conversation_id: 'old-endings', turn_number: 1 };
  await child.write_prompt(token, content, {
    sender_label: 'Owner',
    sender_content: content,
    mode: 'send_now',
    selection_change: null,
    automatic_compaction: true,
  });
  await child.steer(token, content, { sender_label: 'Owner' });
  result('compaction-result', []);
  await vi.waitFor(() => expect(turn_endings).toHaveLength(1));
  expect(turn_endings[0]).toMatchObject({ ending: 'completed' });
  await prompt(2, 'low');
  const cancelled = child.cancel_running_turn();
  result('interrupted-result', [], { terminal_reason: 'aborted_streaming' });
  await cancelled;
  expect(turn_endings[1]).toMatchObject({ ending: 'interrupted', child_disposition: 'reusable' });
  await child.stop();
});

// Risk: a new or resumed child re-enters Auto and its classifier blocks authorized work.
// Reuse the launch-options fixture to prove both entry paths pass the approved native mode.
it.each([null, 'existing-session'])(
  'starts a full-access conversation in bypass mode (resume: %s)',
  async (resume) => {
    const start = new ResolvedConversationStart({
      conversation_id: 'permission-mode',
      backend_key: parse_backend_instance_id('claude'),
      model: 'haiku',
      reasoning_effort: null,
      role_materials: null,
      workspace_folder: '/synthetic/workspace',
      workspace_path_policy: 'absolute',
      access: 'full',
    });
    const client_factory = vi.fn((_options: unknown) => {
      throw new Error('stop after options');
    });
    const child_processes = new ChildProcesses();
    const one_shot_children = new OneShotChildren(child_processes);
    const child = new ClaudeAgentSdkBackendChild({
      child_processes,
      one_shot_children,
      worker_supervision: uncontained_worker_supervision(one_shot_children),
      launch: { claude_executable: '/synthetic/claude' },
      resolved_start: start,
      client_factory: client_factory as never,
      event_sink: { report: async () => {} },
      message_files: {
        keep: async () => new Uint8Array() as never,
        read: async () => new Uint8Array(),
        media_type_of: async () => null,
        path_of: () => '/synthetic/unused',
      },
    });
    await child.start(start, { vendor_session_cursor: resume }).catch(() => {});
    expect(client_factory).toHaveBeenCalledTimes(1);
    const options = client_factory.mock.calls[0]![0] as Record<string, unknown>;
    expect(options.permissionMode).toBe('bypassPermissions');
    expect(options.resume).toBe(resume ?? undefined);
    expect(options).not.toHaveProperty('allowDangerouslySkipPermissions');
  },
);

// The hand-back fixture never evicts a task or list UUID. A replay after both
// histories roll over must not create another start or wake another turn.
it('ignores a list and notice for an evicted agent run', async () => {
  const report = vi.fn(async () => {});
  const wake = vi.fn(async () => {});
  const background = new ClaudeBackground({ report }, wake);
  const task = { description: 'Archive', task_type: 'local_agent', run_id: 'r1' };
  const list = (task_id: string) =>
    background.take_background({
      type: 'system',
      subtype: 'background_tasks_changed',
      uuid: 'list-' + task_id,
      tasks: [{ ...task, task_id }],
    });
  const done = (task_id: string) =>
    background.take_background({
      type: 'system',
      subtype: 'task_notification',
      task_id,
      run_id: task.run_id,
      status: 'completed',
    });
  for (let i = 0; i <= CLAUDE_BACKGROUND_HISTORY_LIMIT; i++) {
    const task_id = String(i);
    await background.take_background({
      ...task,
      type: 'system',
      subtype: 'task_started',
      task_id,
      is_backgrounded: true,
    });
    await list(task_id);
    await done(task_id);
  }
  expect(wake).toHaveBeenCalledTimes(CLAUDE_BACKGROUND_HISTORY_LIMIT + 1);
  report.mockClear();
  wake.mockClear();
  await list('0');
  await done('0');
  expect(report).not.toHaveBeenCalled();
  expect(wake).not.toHaveBeenCalled();
});

// Risk: a root task hand-back after the prompted turn ends previously lost every event.
// Recorded through the real driver capture tee with Claude 2.1.322 / Haiku on 2026-11-24.
// The nested Bash task also finishes first. It must not start a parent turn.
it('replays a recorded background hand-back as a new turn with tools, text, and usage', async () => {
  const frames = JSON.parse(
    readFileSync(
      new URL('../testing/fixtures/background-handback.recorded.json', import.meta.url),
      'utf8',
    ),
  ) as ClaudeSdkMessage[];
  const names = new Map(
    frames
      .filter((frame) => frame.type === 'result')
      .map((frame) => [String(frame.uuid), frame.user_message_uuids as string[]]),
  );
  let prompt_uuid = '';
  const start_agent_turn = vi.fn(async () => ({
    conversation_id: 'background-handback',
    turn_number: 2,
  }));
  const { child, prompt, deliver, reported, turn_endings } = await live_child(
    'background-handback',
    {
      start_agent_turn,
      client: {
        watch_user_message: (uuid) => {
          prompt_uuid = uuid;
        },
        user_message_uuids_for_result: (uuid) =>
          new Set(
            (names.get(uuid ?? '') ?? []).map((name) => (name === '<prompt>' ? prompt_uuid : name)),
          ),
      },
    },
  );
  try {
    await prompt(1, 'low');
    const list = frames.find((f) => f.subtype === 'background_tasks_changed')!;
    const start = frames.find((f) => f.subtype === 'task_started')!;
    const done = frames.findLast((f) => f.subtype === 'task_notification')!;
    const emit = (value: ClaudeSdkMessage) => deliver({ value, done: false });
    // Withhold the final list. The notification alone must end the run and wake the reply.
    for (const frame of frames)
      if (frame === list || frame.subtype !== 'background_tasks_changed') emit(frame);
    await vi.waitFor(() => expect(turn_endings).toHaveLength(2));
    const tasks = () =>
      reported.filter(
        (e) => e instanceof BackgroundTaskStarted || e instanceof BackgroundTaskEnded,
      );
    expect(tasks()).toEqual([
      new BackgroundTaskStarted({
        task_id: String(start.task_id),
        task_description: String(start.description),
        run_id: String(start.run_id),
        tool_call_id: String(start.tool_use_id),
      }),
      new BackgroundTaskEnded({
        task_id: String(start.task_id),
        run_id: String(start.run_id),
        task_status: 'completed',
      }),
    ]);
    // Reuse the task and description. No list ever includes the second run.
    emit({ ...list, uuid: 'late' });
    emit(done);
    await prompt(3, 'low');
    const empty = { ...list, uuid: 'previous-removal', tasks: [] };
    emit({ ...start, run_id: 'r2', tool_use_id: 'second' });
    emit(empty);
    emit({ ...list, uuid: 'older-run' });
    emit(done);
    emit({ ...done, run_id: 'r2', tool_use_id: 'second', status: 'failed' });
    // The third run moves to the background. A replay of an old empty list
    // must not settle it after the first real list contains it.
    emit({ ...start, run_id: 'r3', tool_use_id: 'third', is_backgrounded: false });
    emit({ ...start, subtype: 'task_updated', run_id: 'r3', patch: { is_backgrounded: true } });
    emit({
      ...list,
      uuid: 'third-list',
      tasks: [{ ...start, run_id: 'r3', tool_use_id: undefined }],
    });
    emit(empty);
    // An older entry for r2 cannot close r3 or mask the removal of another task.
    const other = { ...start, task_id: 'other', run_id: 'only', tool_use_id: 'other-tool' };
    emit(other);
    emit({ ...list, uuid: 'both', tasks: [{ ...start, run_id: 'r3' }, other] });
    emit({ ...list, uuid: 'stale-entry', tasks: [{ ...start, run_id: 'r2' }] });
    emit({ ...done, run_id: 'r3', tool_use_id: 'third', status: 'stopped' });
    // The result can precede both the start and the first list. A duplicate
    // must not finish the run twice, or reopen it when the list catches up.
    const early = { ...done, run_id: 'r4', tool_use_id: 'fourth', status: 'failed' };
    emit(early);
    emit(early);
    emit({ ...start, run_id: 'r4', tool_use_id: 'fourth' });
    emit(early);
    emit({ ...list, uuid: 'after-early', tasks: [{ ...start, run_id: 'r4' }] });
    // A provisional list must not consume the link from a later start.
    emit({ ...done, run_id: 'r5', tool_use_id: undefined });
    emit({
      ...list,
      uuid: 'before-link',
      tasks: [{ ...start, run_id: 'r5', tool_use_id: undefined }],
    });
    emit({ ...empty, uuid: 'removed-after-notice' });
    emit({ ...start, run_id: 'r5', tool_use_id: 'fifth' });
    // Both membership changes can precede the start. With no notification
    // or later list, the earlier removal must still settle this exact run.
    const late = { ...start, run_id: 'r6', tool_use_id: 'sixth' };
    emit({ ...list, uuid: 'first-seen', tasks: [{ ...late, tool_use_id: undefined }] });
    emit({ ...empty, uuid: 'already-gone' });
    emit(late);
    // A fresh list can restore membership before the start arrives. The
    // earlier omission must not end the run ahead of its actual notice.
    const relisted = { ...start, run_id: 'r7', tool_use_id: 'seventh' };
    const membership = { ...list, tasks: [{ ...relisted, tool_use_id: undefined }] };
    emit({ ...membership, uuid: 'listed' });
    emit({ ...empty, uuid: 'omitted' });
    emit({ ...membership, uuid: 'relisted' });
    emit(relisted);
    emit({ ...done, run_id: 'r7', tool_use_id: 'seventh' });
    await vi.waitFor(() => expect(tasks()).toHaveLength(16));
    expect(tasks().slice(2)).toMatchObject([
      { run_id: 'r2', tool_call_id: 'second' },
      { run_id: 'r2', task_status: 'failed' },
      { run_id: 'r3', tool_call_id: 'third' },
      { task_id: 'other', tool_call_id: 'other-tool' },
      { task_id: 'other', task_status: 'unreported' },
      { run_id: 'r3', task_status: 'stopped' },
      { run_id: 'r4', tool_call_id: 'fourth' },
      { run_id: 'r4', task_status: 'failed' },
      { run_id: 'r5', tool_call_id: 'fifth' },
      { run_id: 'r5', task_status: 'completed' },
      { run_id: 'r6', tool_call_id: 'sixth' },
      { run_id: 'r6', task_status: 'unreported' },
      { run_id: 'r7', tool_call_id: 'seventh' },
      { run_id: 'r7', task_status: 'completed' },
    ]);
    expect(start_agent_turn).toHaveBeenCalledExactlyOnceWith(
      'Background task "Background sleep and report" completed',
      expect.any(AbortSignal),
      { native_timer: false },
    );
    expect(turn_endings.map((event) => event.ending)).toEqual(['completed', 'completed']);
    const after_first_end = reported.slice(reported.indexOf(turn_endings[0]!) + 1);
    expect(
      after_first_end.some((event) => event instanceof ToolCallStarted && event.title === 'Bash'),
    ).toBe(true);
    expect(after_first_end.some((event) => event instanceof AgentMessageCompleted)).toBe(true);
    expect(after_first_end.some((event) => event instanceof TokenUsageReported)).toBe(true);
  } finally {
    await child.stop();
  }
});

// Capture the SDK's input, including the bytes encoded for its native image block.
it.each(attachment_cases)('Claude sends %s in both a new turn and a steer', async (shape) => {
  const conversation_id = 'attachment-input';
  const input = await attachment_inputs(conversation_id, shape);
  const content: unknown[] = [];
  const state = await live_child(conversation_id, {
    message_files: input.files,
    client: {
      async query(prompt) {
        if (typeof prompt === 'string') content.push([{ type: 'text', text: prompt }]);
        else for await (const user of prompt) content.push(user.message.content);
      },
    },
  });
  const turn = { conversation_id, turn_number: 1 };
  const options = { sender_label: 'Owner', sender_content: input.content };
  try {
    await state.child.write_prompt(turn, input.content, {
      ...options,
      mode: 'steer',
      selection_change: null,
    });
    await expect(state.child.steer(turn, input.content, options)).resolves.toBeInstanceOf(
      BackendSteerAccepted,
    );
    const pieces = [
      { type: 'text', text: expect.stringContaining(input.text) },
      ...(input.file_path
        ? [{ type: 'text', text: expect.stringContaining(input.file_path) }]
        : []),
      ...(input.image_path
        ? [
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: 'image/png',
                data: input.image.toString('base64'),
              },
            },
          ]
        : []),
    ];
    expect(content).toEqual([pieces, pieces]);
  } finally {
    await state.child.stop();
    await input.close();
  }
});

// Gap: AskUserQuestion answer callbacks never carried a managed file reference to readable bytes.
it('Claude receives a readable managed image reference with its structured answer', async () => {
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { ConversationMessageFiles } =
    await import('../../../conversation/record/message_files.ts');
  const { MessageImage } = await import('../../../conversation/message_content.ts');
  const { UserInputAnswer } = await import('../../../conversation/events.ts');
  const { UserInputRequested } = await import('../../../conversation/backends/contracts.ts');
  const root = mkdtempSync(join(tmpdir(), 'claude-answer-'));
  const files = new ConversationMessageFiles(join(root, 'record.sqlite'));
  const state = await live_child('answer-image', { message_files: files });
  try {
    await state.prompt(1, 'low');
    const response = state.can_use_tool(
      'AskUserQuestion',
      {
        questions: [
          {
            question: 'What proof?',
            header: 'Proof',
            options: [{ label: 'Screenshot', description: 'A picture' }],
            multiSelect: false,
          },
        ],
      },
      { signal: new AbortController().signal, toolUseID: 'question', requestId: 'question' },
    );
    await vi.waitFor(() =>
      expect(state.reported.some((event) => event instanceof UserInputRequested)).toBe(true),
    );
    const request = state.reported.find(
      (event) => event instanceof UserInputRequested,
    ) as InstanceType<typeof UserInputRequested>;
    const bytes = Buffer.from('PNG fixture bytes');
    const kept = await files.keep('answer-image', bytes, { media_type: 'image/png' });
    await state.child.answer_user_input(request.request.request_id, [
      new UserInputAnswer({
        question_id: 'What proof?',
        answers: ['Use this screenshot'],
        attachments: [
          new MessageImage({
            stored_file_id: kept.stored_file_id,
            file_name: 'proof.png',
            media_type: 'image/png',
          }),
        ],
      }),
    ]);
    const native = await response;
    if (native === null || native.behavior !== 'allow') throw new Error('Question was not allowed');
    const answer = (native.updatedInput?.answers as Record<string, string>)['What proof?'];
    expect(answer).toContain('Use this screenshot');
    const reference = answer.match(/is available at (.+)\.$/)![1];
    expect(readFileSync(reference)).toEqual(bytes);
  } finally {
    await state.child.stop();
    rmSync(root, { recursive: true, force: true });
  }
});

// Gap: cancellation arrived after the home accepted a turn but before its receipt reached
// the driver. Reuse the existing client and recorded task frames, with no connected host.
it('waits for autonomous activation before cancellation and then accepts the next prompt', async () => {
  const frames = JSON.parse(
    readFileSync(
      new URL('../testing/fixtures/background-handback.recorded.json', import.meta.url),
      'utf8',
    ),
  ) as ClaudeSdkMessage[];
  const notice = frames.findLast((frame) => frame.subtype === 'task_notification')!;
  const snapshot = frames.find((frame) => frame.subtype === 'background_tasks_changed')!;
  const gate = new Deferred<
    import('../../../conversation/backends/contracts.ts').TurnToken | null
  >();
  const start_agent_turn = vi.fn(() => gate.promise);
  const interrupt = vi.fn(async () => [new Set<string>(), new Set<string>()] as const);
  const state = await live_child('pending-cancel', {
    start_agent_turn,
    client: { interrupt_and_cancel_queued: interrupt },
  });
  try {
    state.deliver({ value: snapshot, done: false });
    state.deliver({
      value: frames.find((frame) => frame.subtype === 'task_started')!,
      done: false,
    });
    state.deliver({ value: notice, done: false });
    await vi.waitFor(() => expect(start_agent_turn).toHaveBeenCalledOnce());
    let cancelled = false;
    const cancellation = state.child.cancel_running_turn().then(() => {
      cancelled = true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(cancelled).toBe(false);
    expect(interrupt).not.toHaveBeenCalled();
    gate.resolve({ conversation_id: 'pending-cancel', turn_number: 2 });
    await vi.waitFor(() => expect(interrupt).toHaveBeenCalledOnce());
    const result = frames.findLast((frame) => frame.type === 'result')!;
    state.deliver({ value: result, done: false });
    await cancellation;
    expect(state.turn_endings).toMatchObject([{ ending: 'interrupted' }]);
    await state.prompt(3, 'low');
  } finally {
    gate.resolve(null);
    await state.child.stop();
  }
});

// Gap: an unavailable home must not keep the SDK reader alive during native shutdown.
it('aborts a pending autonomous receipt when the Claude child stops', async () => {
  const frames = JSON.parse(
    readFileSync(
      new URL('../testing/fixtures/background-handback.recorded.json', import.meta.url),
      'utf8',
    ),
  ) as ClaudeSdkMessage[];
  let signal: AbortSignal | undefined;
  const start_agent_turn = vi.fn((_reason: string, cancel?: AbortSignal) => {
    signal = cancel;
    return new Promise<null>((resolve) =>
      cancel!.addEventListener('abort', () => resolve(null), { once: true }),
    );
  });
  const state = await live_child('pending-shutdown', { start_agent_turn });
  try {
    state.deliver({
      value: frames.find((frame) => frame.subtype === 'background_tasks_changed')!,
      done: false,
    });
    state.deliver({
      value: frames.find((frame) => frame.subtype === 'task_started')!,
      done: false,
    });
    state.deliver({
      value: frames.findLast((frame) => frame.subtype === 'task_notification')!,
      done: false,
    });
    await vi.waitFor(() => expect(start_agent_turn).toHaveBeenCalledOnce());
    await state.child.stop();
    expect(signal?.aborted).toBe(true);
    expect(state.turn_endings).toHaveLength(0);
  } finally {
    await state.child.stop();
  }
});

// Prior driver-only cases miss the core settlement barrier that must release a stale steer.
it('a stale local steer releases the prior ending and autonomous activation', async () => {
  const { observe_promise } = await import('../../../core/promise_observer.ts');
  const { PromptDeliveryQueued } = await import('../../../conversation/contracts.ts');
  const f = setup();
  await f.start();
  await f.send();
  const core_state = f.core.conversations.get('core')!;
  const sink = core_state.child_event_sink!;
  const start_agent_turn = vi.fn((reason: string, signal?: AbortSignal) =>
    sink!.start_agent_turn!(reason, signal),
  );
  const native = await live_child('core', { start_agent_turn });
  core_state.child = native.child;
  const gate = new Deferred<void>();
  const entered = new Deferred<void>();
  const original = f.core.begin_attempt.bind(f.core);
  const spy = vi.spyOn(f.core, 'begin_attempt').mockImplementation(async (...args) => {
    if (args[2] === 'steer') {
      entered.resolve();
      await gate.promise;
    }
    return original(...args);
  });
  let steering: Promise<unknown> | undefined;
  try {
    steering = f.core.send('core', text_message_content('steer'), {
      sender_label: 'Owner',
      sender_message_id: 'review-steer',
      mode: 'steer',
    });
    await entered.promise;
    // The driver ended its old turn. Its durable end waits behind the admitted steer.
    await sink.report(core_state.running_turn!.token, new TurnEnded({ ending: 'completed' }));
    const frames = JSON.parse(
      readFileSync(
        new URL('../testing/fixtures/background-handback.recorded.json', import.meta.url),
        'utf8',
      ),
    ) as ClaudeSdkMessage[];
    native.deliver({
      value: frames.find((frame) => frame.subtype === 'background_tasks_changed')!,
      done: false,
    });
    native.deliver({
      value: frames.find((frame) => frame.subtype === 'task_started')!,
      done: false,
    });
    native.deliver({
      value: frames.findLast((frame) => frame.subtype === 'task_notification')!,
      done: false,
    });
    await vi.waitFor(() => expect(start_agent_turn).toHaveBeenCalledOnce());
    gate.resolve();
    const observed = await observe_promise(steering, 1000);
    expect(observed.completed).toBe(true);
    if (observed.completed) expect(observed.value).toBeInstanceOf(PromptDeliveryQueued);
    expect(core_state.steer_settlements.size).toBe(0);
    const activation = start_agent_turn.mock.results[0]!.value;
    expect((await observe_promise(activation, 1000)).completed).toBe(true);
  } finally {
    gate.resolve();
    spy.mockRestore();
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
    await steering?.catch(() => {});
    await native.child.stop();
  }
});

// Gap: Stop must interrupt SDK work even when core admission declines its new turn.
it('interrupts a refused autonomous activation and keeps a fresh prompt separate', async () => {
  const { observe_promise } = await import('../../../core/promise_observer.ts');
  const f = setup();
  await f.start();
  await f.send();
  const core_state = f.core.conversations.get('core')!;
  const sink = core_state.child_event_sink!;
  const start_agent_turn = vi.fn((reason: string, signal?: AbortSignal) =>
    sink!.start_agent_turn!(reason, signal),
  );
  const interrupt_native = vi.fn(async () => [new Set<string>(), new Set<string>()] as const);
  let fresh_uuid = '';
  const native = await live_child('core', {
    start_agent_turn,
    report: (turn, event) => sink.report(turn, event),
    client: {
      interrupt_and_cancel_queued: interrupt_native,
      watch_user_message: (uuid) => {
        fresh_uuid = uuid;
      },
      user_message_uuids_for_result: (uuid) => new Set(uuid === 'fresh-result' ? [fresh_uuid] : []),
    },
  });
  core_state.child = native.child;
  const gate = new Deferred<void>();
  const entered = new Deferred<void>();
  const original = f.core.begin_attempt.bind(f.core);
  const spy = vi.spyOn(f.core, 'begin_attempt').mockImplementation(async (...args) => {
    if (args[2] === 'cancel') {
      entered.resolve();
      await gate.promise;
    }
    return original(...args);
  });
  let steering: Promise<unknown> | undefined;
  try {
    steering = f.core.interrupt('core');
    await entered.promise;
    // The driver ended its old turn. The core owns cancellation of the prior turn.
    await sink.report(core_state.running_turn!.token, new TurnEnded({ ending: 'completed' }));
    const frames = JSON.parse(
      readFileSync(
        new URL('../testing/fixtures/background-handback.recorded.json', import.meta.url),
        'utf8',
      ),
    ) as ClaudeSdkMessage[];
    native.deliver({
      value: frames.find((frame) => frame.subtype === 'background_tasks_changed')!,
      done: false,
    });
    native.deliver({
      value: frames.find((frame) => frame.subtype === 'task_started')!,
      done: false,
    });
    native.deliver({
      value: frames.findLast((frame) => frame.subtype === 'task_notification')!,
      done: false,
    });
    await vi.waitFor(() => expect(start_agent_turn).toHaveBeenCalledOnce());
    gate.resolve();
    const observed = await observe_promise(steering, 1000);
    expect(observed.completed).toBe(true);
    expect(core_state.running_turn).toBeNull();
    expect(interrupt_native).toHaveBeenCalledOnce();
    expect(
      f.store.read_events_after('core', 0).some((row) => row.kind === 'agent_turn_started'),
    ).toBe(false);
    await f.core.send('core', text_message_content('Fresh prompt'), {
      sender_label: 'Owner',
      sender_message_id: 'fresh-prompt',
    });
    const fresh_turn = core_state.running_turn!.token;
    const old_result = frames.findLast((frame) => frame.type === 'result')!;
    native.deliver({ value: old_result, done: false });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(native.turn_endings).toHaveLength(0);
    expect(core_state.running_turn?.token).toEqual(fresh_turn);
    native.deliver({
      value: { ...old_result, uuid: 'fresh-result', origin: { kind: 'human' } },
      done: false,
    });
    await vi.waitFor(() => expect(native.turn_endings).toHaveLength(1));
    await f.core.wait_until_quiescent();
    expect(core_state.running_turn).toBeNull();
  } finally {
    gate.resolve();
    spy.mockRestore();
    await f.core.shutdown({ deadline: performance.now() / 1000 + 10 });
    await steering?.catch(() => {});
    await native.child.stop();
  }
});

// Gap: native dispatch joins its receipt before it calls the real driver, so an adapter-only
// in-flight cancellation probe misses refused SDK work whose receipt already settled.
// Reuse the injected SDK client and actual native dispatcher, without a backend or listener.
it.each(['owned-first', 'background-first'] as const)(
  'native cancellation reaches refused SDK work and preserves catalog results (%s)',
  async (order) => {
    const { MachineRunnerEvents } = await import('../../../executor/machine/runner/events.ts');
    const { MachineSourceWork } = await import('../../../executor/machine/runner/source_work.ts');
    const { MachineChildState } = await import('../../../executor/machine/runner/state.ts');
    const { dispatch_command } = await import('../../../executor/machine/runner/commands.ts');
    const { FifoLock } = await import('../../../conversation/runtime/state.ts');
    const frames = JSON.parse(
      readFileSync(
        new URL('../testing/fixtures/background-handback.recorded.json', import.meta.url),
        'utf8',
      ),
    ) as ClaudeSdkMessage[];
    const receipt = new Deferred<
      import('../../../executor/wire.generated.ts').AcceptanceReceipt | null
    >();
    const confirm = vi.fn(() => receipt.promise);
    let sink: import('../../../conversation/backends/contracts.ts').BackendEventSink | undefined;
    const start_agent_turn = vi.fn((reason: string, signal?: AbortSignal) =>
      sink!.start_agent_turn!(reason, signal),
    );
    const interrupt = vi.fn(async () => [new Set<string>(), new Set<string>()] as const);
    const native = await live_child('native-refused', {
      start_agent_turn,
      // Startup catalog/session news precedes this native dispatcher fixture.
      report: async (turn, event) => {
        await sink?.report(turn, event);
      },
      client: { interrupt_and_cancel_queued: interrupt },
    });
    const reference = {
      executor_incarnation: 'inc',
      child_id: 'child',
      conversation_id: 'native-refused',
    };
    const child = {
      reference,
      native: native.child,
      active_turn: null,
      pending_agent_turn: null,
      lock: new FifoLock(),
      open_tool_calls: new Set(),
      background_task_ids: new Set(),
    } as unknown as import('../../../executor/machine/runner/contracts.ts').MachineRunningChild;
    const state = new MachineChildState();
    const sources = new MachineSourceWork(state, () => false);
    const children = { get: () => child, is_retiring: () => false };
    sink = new MachineRunnerEvents({
      state,
      sources,
      native_children:
        children as unknown as import('../../../executor/machine/runner/contracts.ts').MachineNativeChildrenContract,
      publication: { add: async () => {} },
      live: null,
      supports_agent_turns: () => true,
      confirm_agent_turn: confirm,
    }).event_sink(reference);
    const dependencies = {
      incarnation: 'inc',
      state,
      native_children: children,
    } as unknown as import('../../../executor/machine/runner/command_contracts.ts').MachineCommandDependencies;
    const dispatch = (command: import('../../../executor/wire.generated.ts').ChildCommand) =>
      dispatch_command(
        dependencies,
        command,
        new Map(),
        {} as import('../../../executor/machine/runner/command_contracts.ts').MachineCommandWork,
        () => {},
      );
    try {
      native.deliver({
        value: frames.find((frame) => frame.subtype === 'background_tasks_changed')!,
        done: false,
      });
      native.deliver({
        value: frames.find((frame) => frame.subtype === 'task_started')!,
        done: false,
      });
      const notice = frames.findLast((frame) => frame.subtype === 'task_notification')!;
      native.deliver({ value: notice, done: false });
      await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
      const cancellation = dispatch({
        command_id: 'cancel',
        child: reference,
        turn: { conversation_id: 'native-refused', turn_number: 2 },
        operation: 'cancel_running_turn',
        arguments: { kind: 'cancel_running_turn' },
      });
      receipt.resolve({
        result: { applied: false, turn: null },
      } as unknown as import('../../../executor/wire.generated.ts').AcceptanceReceipt);
      await cancellation;
      expect(interrupt).toHaveBeenCalledOnce();
      expect(native.turn_endings).toHaveLength(0);
      await dispatch({
        command_id: 'compact',
        child: reference,
        turn: { conversation_id: 'native-refused', turn_number: 3 },
        operation: 'write_prompt',
        arguments: {
          kind: 'write_prompt',
          content: [{ text: '/compact' }],
          sender_content: [{ text: '/compact' }],
          sender_label: 'Owner',
          sender_message_count: 1,
          mode: 'queue',
          model_change: null,
          reasoning_effort_change: null,
          automatic_compaction: true,
        },
      });
      const recorded = frames.findLast((frame) => frame.type === 'result')!;
      const background =
        order === 'owned-first' ? recorded : { ...recorded, origin: { kind: 'task-notification' } };
      const own = {
        ...recorded,
        uuid: 'compact-result',
        origin: order === 'owned-first' ? undefined : { kind: 'human' },
      };
      if (order === 'owned-first') {
        native.deliver({ value: own, done: false });
        await vi.waitFor(() => expect(native.turn_endings).toHaveLength(1));
        // The old activity still exists. Another notice must not reopen a turn yet.
        native.deliver({ value: notice, done: false });
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(start_agent_turn).toHaveBeenCalledOnce();
        native.deliver({ value: background, done: false });
      } else {
        native.deliver({ value: background, done: false });
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(native.turn_endings).toHaveLength(0);
        native.deliver({ value: own, done: false });
      }
      await vi.waitFor(() => expect(native.turn_endings).toHaveLength(1));
      // A distinct next task proves that clearing the old marker does not suppress future wakes.
      native.deliver({
        value: {
          type: 'system',
          subtype: 'background_tasks_changed',
          tasks: [{ task_id: 'next', description: 'Next background task' }],
        },
        done: false,
      });
      native.deliver({ value: { ...notice, task_id: 'next', run_id: 'next-run' }, done: false });
      await vi.waitFor(() => expect(start_agent_turn).toHaveBeenCalledTimes(2));
      expect(native.turn_endings).toMatchObject([{ ending: 'completed' }]);
      expect(child.active_turn).toBeNull();
      await sources.finish();
    } finally {
      receipt.resolve(null);
      await native.child.stop();
    }
  },
);

it('takes live and result-only safety refusals once each through the existing wire event', async () => {
  const { child, prompt, deliver, turn_endings, reported, prompt_uuids, result } =
    await child_with_named_results('safety-refusals');
  await prompt(1, 'low');
  deliver({
    done: false,
    value: {
      type: 'system',
      subtype: 'permission_denied',
      tool_use_id: 'a',
      tool_name: 'Bash',
      decision_reason: 'Classifier refused',
      session_id: null,
    },
  });
  result('result', [prompt_uuids[0]!], {
    permission_denials: [
      { tool_use_id: 'a', tool_name: 'Bash' },
      { tool_use_id: 'b', tool_name: 'Read' },
    ],
  });
  await vi.waitFor(() => expect(turn_endings).toHaveLength(1));
  const replies = reported.filter(
    (event): event is CommandReplyReported => event instanceof CommandReplyReported,
  );
  expect(replies.map((event) => parse_safety_refusal(event.reply_text))).toEqual([
    { tool_call_id: 'a', tool_name: 'Bash', reason: 'Classifier refused' },
    { tool_call_id: 'b', tool_name: 'Read', reason: null },
  ]);
  const [method, args] = encode_backend_event(replies[0]!);
  expect(method).toBe('command_reply_reported');
  expect(decode_event_arguments({ method, arguments: args })).toEqual(replies[0]);
  await child.stop();
});

// Existing completion tests do not cover a persistence failure after the result,
// or a startup/settings notice when there is no active turn.
it('preserves system notices before and after a turn without a second ending', async () => {
  const state = await child_with_named_results('system-notices');
  const send = async (value: ClaudeSdkMessage) => {
    const count = state.reported.filter((event) => event instanceof SystemNoticeReported).length;
    state.deliver({ value, done: false });
    await vi.waitFor(() =>
      expect(state.reported.filter((event) => event instanceof SystemNoticeReported)).toHaveLength(
        count + 1,
      ),
    );
  };
  try {
    await send({
      type: 'system',
      subtype: 'informational',
      content: 'Settings file was skipped.',
      session_id: 'session',
    });
    await state.prompt(1, 'low');
    state.result('notice-result', state.prompt_uuids);
    await vi.waitFor(() => expect(state.turn_endings).toHaveLength(1));
    await send({
      type: 'system',
      subtype: 'session_writes_lost',
      lost: ['transcript'],
      transcript_session_ids: ['earlier-session'],
      error_code: 'ENOSPC',
      session_id: 'session',
    });
    await send({
      type: 'system',
      subtype: 'session_writes_lost',
      lost: ['global_config'],
      error_code: 'EDQUOT',
      session_id: 'session',
    });
    await send({
      type: 'system',
      subtype: 'notification',
      text: 'Permission settings could not be saved.',
    });
    const notices = state.reported.filter(
      (event): event is SystemNoticeReported => event instanceof SystemNoticeReported,
    );
    expect(notices[0]!.notice_text).toContain('Settings file was skipped.');
    expect(notices[1]!.notice_text).toContain('history for sessions earlier-session');
    expect(notices[1]!.notice_text).toContain('ENOSPC');
    expect(notices[2]!.notice_text).toContain('global configuration');
    expect(notices[2]!.notice_text).not.toContain('history');
    expect(state.turn_endings).toHaveLength(1);
    expect(state.turn_endings[0]!.ending).toBe('completed');
  } finally {
    await state.child.stop();
  }
});

// Risk: Claude runs a timer's prompt in its own process. Before this, the fire left no Panels turn,
// and its tool use and reply went nowhere. The frames follow a CronCreate fire that CLI 2.1.341
// recorded: the lifecycle frame names the scheduler before any other frame of the command.
it('records a timer fire as one agent turn and stops a fire that Panels refuses', async () => {
  const fire = (command_uuid: string, text: string): ClaudeSdkMessage[] => [
    { type: 'command_lifecycle', command_uuid, state: 'started', wakeup_source: 'schedule_wakeup' },
    { type: 'system', subtype: 'init', session_id: 'session' },
    {
      type: 'assistant',
      message: {
        model: 'haiku',
        content: [{ type: 'tool_use', id: `${command_uuid}-bash`, name: 'Bash', input: {} }],
      },
    },
    {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: `${command_uuid}-bash` }] },
    },
    { type: 'assistant', message: { model: 'haiku', content: [{ type: 'text', text }] } },
    {
      type: 'result',
      subtype: 'success',
      is_error: false,
      duration_ms: 1,
      duration_api_ms: 1,
      num_turns: 1,
      session_id: 'session',
      uuid: `${command_uuid}-result`,
    },
    { type: 'command_lifecycle', command_uuid, state: 'completed' },
  ];
  let admit = true;
  const start_agent_turn = vi.fn(
    async (_reason: string, _signal?: AbortSignal, _options?: { native_timer: boolean }) =>
      admit ? { conversation_id: 'timer', turn_number: 2 } : null,
  );
  const interrupt_running_command = vi.fn(async () => {});
  const { child, deliver, reported, turn_endings, prompt, hooks } = await live_child('timer', {
    vendor_session_cursor: 'session',
    start_agent_turn,
    admits_native_timers: true,
    client: { interrupt_running_command },
  });
  try {
    for (const frame of fire('first', 'Fired')) deliver({ value: frame, done: false });
    await vi.waitFor(() => expect(turn_endings).toHaveLength(1));
    expect(turn_endings[0]!.ending).toBe('completed');
    expect(start_agent_turn).toHaveBeenCalledExactlyOnceWith(
      'A timer that the agent scheduled fired',
      expect.any(AbortSignal),
      { native_timer: true },
    );
    const first = reported.slice();
    expect(first.some((event) => event instanceof ToolCallStarted)).toBe(true);
    expect(first.some((event) => event instanceof AgentMessageCompleted)).toBe(true);

    admit = false;
    const [started, ...rest] = fire('second', 'Not admitted');
    deliver({ value: started!, done: false });
    await vi.waitFor(() => expect(interrupt_running_command).toHaveBeenCalledOnce());
    // A prompt waits until the stopped run settles, so their frames cannot mix.
    let prompted = false;
    const prompting = prompt(3, 'low').then(() => (prompted = true));
    for (const frame of rest) deliver({ value: frame, done: false });
    await prompting;
    expect(prompted).toBe(true);
    const second = reported.slice(first.length);
    expect(second.filter((event) => event instanceof SystemNoticeReported)).toHaveLength(1);
    expect(second.some((event) => event instanceof AgentMessageCompleted)).toBe(false);
    expect(turn_endings).toHaveLength(1);

    // Claude's hooks report what can still fire: a scheduling call, then each turn's list.
    const signal = new AbortController().signal;
    const timers = () =>
      reported
        .filter((event) => event instanceof NativeTimersReported)
        .map((e) => e.timers_can_fire);
    await hooks.PostToolUse![0]!.hooks[0]!(
      { hook_event_name: 'PostToolUse', tool_name: 'CronCreate' } as never,
      undefined,
      { signal },
    );
    await hooks.Stop![0]!.hooks[0]!({ hook_event_name: 'Stop' } as never, undefined, { signal });
    await hooks.Stop![0]!.hooks[0]!(
      { hook_event_name: 'Stop', session_crons: [] } as never,
      undefined,
      { signal },
    );
    await vi.waitFor(() => expect(timers()).toEqual([true, false]));
  } finally {
    await child.stop();
  }
});
