import { encode_safety_refusal } from '../../../conversation/safety_refusal.ts';
/** Mapper risks are below the SDK/core connection already covered by the direct driver. */
import { expect, it, vi } from 'vitest';
import * as B from '../../../conversation/backends/contracts.ts';
import { ClaudeEvents, validate_message } from './events.ts';
import { TurnInFlight } from './turn.ts';

function fixture() {
  const events: { turn: B.TurnToken | null; event: B.BackendEventValue }[] = [];
  const mapper = new ClaudeEvents({
    report: async (turn, event) => {
      events.push({ turn, event });
    },
  });
  const turn = new TurnInFlight({ conversation_id: 'synthetic', turn_number: 1 });
  return { mapper, turn, events };
}
it('keeps parent text order around tools while dropping thought text and nested speech', async () => {
  const { mapper, turn, events } = fixture();
  await mapper.assistant_message(turn, {
    type: 'assistant',
    parent_tool_use_id: null,
    message: {
      model: 'model',
      content: [
        { type: 'text', text: 'before' },
        {
          type: 'tool_use',
          id: 'plan',
          name: 'TodoWrite',
          input: { todos: [{ content: 'Step', status: 'pending' }] },
        },
        { type: 'thinking', thinking: 'never store this', signature: 'sig' },
        { type: 'text', text: 'after' },
      ],
    },
  });
  await mapper.assistant_message(turn, {
    type: 'assistant',
    parent_tool_use_id: 'plan',
    message: { model: 'model', content: [{ type: 'text', text: 'nested' }] },
  });
  expect(events.map(({ event }) => event.constructor.name)).toEqual([
    'AgentMessageCompleted',
    'PlanUpdated',
    'ToolCallStarted',
    'ModelThinkingHappened',
    'AgentMessageCompleted',
  ]);
  expect(JSON.stringify(events)).not.toContain('never store this');
  expect(JSON.stringify(events)).not.toContain('nested');
  expect(events[0].event).toMatchObject({ content: [{ text: 'before' }] });
  expect(events[2].event).toMatchObject({
    detail: '{"todos":[{"content":"Step","status":"pending"}]}',
  });
  expect(events[4].event).toMatchObject({ content: [{ text: 'after' }] });
});
// An unlisted tool, an MCP tool among them, is `other`; the row keeps the name Claude gave it.
it('maps an MCP tool to other and keeps the raw tool name as the title', async () => {
  const { mapper, turn, events } = fixture();
  await mapper.assistant_message(turn, {
    type: 'assistant',
    parent_tool_use_id: null,
    message: {
      model: 'model',
      content: [
        { type: 'tool_use', id: 'mcp', name: 'mcp__server__tool', input: {} },
        { type: 'tool_use', id: 'shell', name: 'Bash', input: { command: 'ls' } },
      ],
    },
  });
  expect(events.map(({ event }) => event)).toMatchObject([
    { tool_call_id: 'mcp', title: 'mcp__server__tool', tool_kind: 'other' },
    { tool_call_id: 'shell', title: 'Bash', tool_kind: 'execute' },
  ]);
});
it('attributes streamed tool text and preserves a late parent message through unknown block additions', async () => {
  const { mapper, turn, events } = fixture();
  await mapper.stream_event(turn, {
    type: 'stream_event',
    parent_tool_use_id: 'owned-tool',
    event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'progress' } },
  });
  await mapper.assistant_message(
    turn,
    {
      type: 'assistant',
      message: {
        model: 'model',
        content: [
          { type: 'text', text: 'late' },
          { type: 'future-addition', metadata: {} },
        ],
      },
    },
    true,
  );
  expect(events[0].event).toEqual(
    new B.ToolCallProgress({ tool_call_id: 'owned-tool', detail: 'progress' }),
  );
  expect(events[1].event).toMatchObject({ content: [{ text: 'late' }] });
});
// A stop request alone does not remove a Claude task. Check the authoritative snapshot
// alongside a busy shell, a subagent and a task that becomes ambient.
it('times out only a quiet shell and waits for Claude to remove it', async () => {
  const { mapper, events } = fixture();
  const idle = { task_id: 'idle', description: 'Quiet', task_type: 'local_bash' };
  const active = { task_id: 'active', description: 'Busy', task_type: 'local_bash' };
  const agent = { task_id: 'agent', description: 'Other', task_type: 'local_agent' };
  const stop_task = vi.fn(async () => {});
  let size = 0;
  const task_output_bytes = async (id: string) => {
    if (id === 'idle' && size > 0) throw new Error('Output unavailable');
    return id === 'active' ? size : 0;
  };
  const snapshot = async (tasks: unknown[]) => {
    await mapper.take_background({ type: 'system', subtype: 'background_tasks_changed', tasks });
    mapper.watch_shell_tasks({ stop_task, task_output_bytes });
  };
  vi.useFakeTimers();
  try {
    await mapper.take_background({ type: 'system', subtype: 'task_started', task_id: 'not-live' });
    expect(events).toEqual([]);
    await snapshot([idle, active, agent]);
    await vi.advanceTimersByTimeAsync(5 * 60 * 60 * 1000);
    size = 100;
    await snapshot([idle, active, agent]);
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(stop_task).toHaveBeenCalledExactlyOnceWith('idle');
    expect(events.some(({ event }) => event instanceof B.BackgroundTaskEnded)).toBe(false);
    await mapper.take_background({
      type: 'system',
      subtype: 'task_updated',
      task_id: 'active',
      patch: { status: 'killed' },
    });
    await snapshot([{ ...agent, ambient: true }]);
    expect(events.map(({ event }) => event)).toEqual([
      new B.BackgroundTaskStarted({ task_id: 'idle', task_description: 'Quiet' }),
      new B.BackgroundTaskStarted({ task_id: 'active', task_description: 'Busy' }),
      new B.BackgroundTaskStarted({ task_id: 'agent', task_description: 'Other' }),
      new B.BackgroundTaskEnded({ task_id: 'idle', task_status: 'timed_out' }),
      new B.BackgroundTaskEnded({ task_id: 'active', task_status: 'killed' }),
      new B.BackgroundTaskEnded({ task_id: 'agent', task_status: 'ambient' }),
    ]);
    expect(events.every(({ turn }) => turn === null)).toBe(true);
  } finally {
    mapper.forget_background_tasks();
    vi.useRealTimers();
  }
});
it('rejects missing consumed fields before native facts can reach the sink', () => {
  expect(() =>
    validate_message({
      type: 'assistant',
      session_id: 'substitute',
      message: { model: 'model', content: [{ type: 'text' }] },
    }),
  ).toThrow("Missing required field in assistant message: 'text'");
  expect(() => validate_message({ type: 'assistant', message: { content: [] } })).toThrow(
    "Missing required field in assistant message: 'model'",
  );
  expect(() =>
    validate_message({
      type: 'assistant',
      message: { model: 'model', content: [{ type: 'tool_use', name: 'Read', input: {} }] },
    }),
  ).toThrow("Missing required field in assistant message: 'id'");
});
it('uses all Claude input categories for context size and skips incomplete counts', async () => {
  const { mapper, turn, events } = fixture();
  await mapper.usage(turn, {
    type: 'result',
    usage: {
      input_tokens: 100,
      cache_read_input_tokens: 20000,
      cache_creation_input_tokens: 10000,
      output_tokens: 10,
    },
  });
  await mapper.usage(turn, {
    type: 'result',
    usage: { input_tokens: 100, cache_read_input_tokens: 20000 },
  });
  expect(events[0].event).toMatchObject({
    input_tokens: 100,
    cached_input_tokens: 20000,
    context_input_tokens: 30100,
  });
  expect(events[1].event).toMatchObject({ context_input_tokens: null });
});

it('keeps one refusal per tool call and retains a live reason', async () => {
  const { mapper, turn, events } = fixture();
  await mapper.safety_refusal(turn, {
    tool_use_id: 'a',
    tool_name: 'Bash',
    decision_reason: 'Blocked by classifier',
  });
  await mapper.safety_refusal(turn, { tool_use_id: 'a', tool_name: 'Bash' });
  await mapper.safety_refusal(turn, { tool_use_id: 'b', tool_name: 'Read' });
  expect(events.map(({ event }) => event)).toEqual([
    new B.CommandReplyReported({
      reply_text: encode_safety_refusal({
        tool_call_id: 'a',
        tool_name: 'Bash',
        reason: 'Blocked by classifier',
      }),
    }),
    new B.CommandReplyReported({
      reply_text: encode_safety_refusal({ tool_call_id: 'b', tool_name: 'Read', reason: null }),
    }),
  ]);
});
