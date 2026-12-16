/** The shared ACP child against a scripted ACP peer: each flavor hook and each base rule at its point. */
import { afterEach, expect, test, vi } from 'vitest';
import { RequestError } from '@agentclientprotocol/sdk/unstable';
import type { AnyMessage } from '@agentclientprotocol/sdk/unstable';
import { parse_backend_instance_id } from '../core/identity.ts';
import { ChildProcesses, OneShotChildren } from '../../lifecycle/owned_processes.ts';
import {
  AgentMessageCompleted,
  AgentMessageDelta,
  BackendStreamEnded,
  BackgroundTaskStarted,
  BackgroundTaskEnded,
  PermissionAskRaised,
  BackendSpawnFailed,
  NativeTimersReported,
  NeedsRebind,
  PromptWriteFailed,
  PromptWriteRefused,
  ToolCallFinished,
  TurnEnded,
} from '../../conversation/backends/contracts.ts';
import type {
  BackendEventSink,
  BackendEventValue,
  TurnToken,
} from '../../conversation/backends/contracts.ts';
import {
  ConversationAccess,
  PromptDeliveryMode,
  ResolvedConversationStart,
} from '../../conversation/contracts.ts';
import { text_message_content } from '../../conversation/message_content.ts';
import type { ConversationMessageFiles } from '../../conversation/message_files.ts';
import { uncontained_worker_supervision } from '../testing/uncontained_supervision.ts';
import { AcpBackendChild } from './child.ts';
import { AcpClient, AcpLauncher, type AcpHandlers } from './client.ts';
import { OPEN_TOOL_CALL_SILENCE_LIMITS } from './configuration.ts';
import type { AcpFlavor } from './flavor.ts';
import { session_models } from '../hermes_agent/runtime.ts';
import { antigravity_schedules_native_timer } from '../antigravity/runtime/background_work.ts';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
type Answer = { result: unknown } | { error: { code: number; message: string } } | null;
const SESSION = 'scripted-session';
const MODEL_OPTION = (current: string, values: readonly string[]) => ({
  id: 'model',
  name: 'Model',
  category: 'model',
  type: 'select',
  currentValue: current,
  options: values.map((value) => ({ value, name: value })),
});
const EFFORT_OPTION = (current: string, values: readonly string[]) => ({
  id: 'thought_level',
  name: 'Thinking Level',
  category: 'thought_level',
  type: 'select',
  currentValue: current,
  options: values.map((value) => ({ value, name: value })),
});
const NEW_SESSION = {
  sessionId: SESSION,
  configOptions: [MODEL_OPTION('family', ['family'])],
};
/**
 * A scripted ACP peer over in-memory streams. `answer` replies to each request; null holds the
 * reply until the test sends it with `reply`. `hold_prompt_write` keeps each prompt's write in
 * the stream until it settles.
 */
function scripted(
  flavor_hooks: Partial<AcpFlavor>,
  answer: (method: string, params: unknown) => Answer,
  options: {
    hold_prompt_write?: Promise<void>;
    publication?: () => Promise<void>;
    start_agent_turn?: BackendEventSink['start_agent_turn'];
  } = {},
) {
  let callbacks!: AcpHandlers;
  let input!: ReadableStreamDefaultController<AnyMessage>;
  const writes: AnyMessage[] = [];
  const events: BackendEventValue[] = [];
  const tokens: (TurnToken | null)[] = [];
  const ended = Promise.withResolvers<TurnEnded>();
  const flavor: AcpFlavor = {
    label: 'Scripted',
    launch: () => ({ argv: ['scripted'], environment_overrides: [] }),
    ...flavor_hooks,
  };
  vi.spyOn(AcpLauncher.prototype, 'start').mockImplementation(async (_spawn, _start, handlers) => {
    callbacks = handlers!;
    return new AcpClient(
      {
        readable: new ReadableStream<AnyMessage>({
          start(controller) {
            input = controller;
          },
        }),
        writable: new WritableStream<AnyMessage>({
          async write(message) {
            if ('method' in message && message.method === 'session/prompt')
              await options.hold_prompt_write;
            writes.push(message);
            if (!('method' in message) || !('id' in message)) return;
            const reply = answer(message.method, 'params' in message ? message.params : undefined);
            if (reply !== null)
              queueMicrotask(() => input.enqueue({ jsonrpc: '2.0', id: message.id, ...reply }));
          },
        }),
      },
      handlers,
    );
  });
  vi.spyOn(AcpLauncher.prototype, 'stop').mockResolvedValue();
  vi.spyOn(AcpLauncher.prototype, 'standard_error_tail').mockReturnValue(null);
  const resolved = new ResolvedConversationStart({
    conversation_id: 'scripted',
    backend_key: parse_backend_instance_id('scripted'),
    model: 'family',
    reasoning_effort: null,
    role_materials: null,
    workspace_folder: '/scripted',
    access: ConversationAccess.full,
  });
  const child_processes = new ChildProcesses();
  const child = new AcpBackendChild(
    flavor,
    {
      child_processes,
      worker_supervision: uncontained_worker_supervision(new OneShotChildren(child_processes)),
    },
    {
      resolved_start: resolved,
      event_sink: {
        start_agent_turn: options.start_agent_turn,
        async report(_turn, event) {
          tokens.push(_turn);
          events.push(event);
          if (event instanceof TurnEnded) {
            ended.resolve(event);
            await options.publication?.();
          }
        },
      },
      message_files: {} as ConversationMessageFiles,
    },
  );
  const requests = (method: string) =>
    writes.filter((message) => 'method' in message && message.method === method);
  return {
    child,
    get callbacks() {
      return callbacks;
    },
    resolved,
    writes,
    events,
    tokens,
    ended: ended.promise,
    requests,
    /** Answer the newest request of that method. */
    reply(method: string, outcome: NonNullable<Answer>) {
      const request = requests(method).at(-1);
      if (!request || !('id' in request)) throw new Error(`no ${method} request`);
      input.enqueue({ jsonrpc: '2.0', id: request.id, ...outcome });
    },
    update(update: Record<string, unknown>) {
      input.enqueue({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId: SESSION, update },
      });
    },
    /** The agent asks permission to run the tool call `tool_call_id`. Its ask id is `<id>:<n>`. */
    ask(tool_call_id: string, paths: string[] = [tool_call_id]) {
      input.enqueue({
        jsonrpc: '2.0',
        id: `ask-${tool_call_id}`,
        method: 'session/request_permission',
        params: {
          sessionId: SESSION,
          toolCall: {
            toolCallId: tool_call_id,
            title: 'Edit file',
            kind: 'edit',
            locations: paths.map((path) => ({ path })),
          },
          options: [
            { optionId: 'plan_bypass', name: 'Continue', kind: 'allow_once' },
            { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
            { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
          ],
        },
      });
    },
    /** The agent's process ends: its output closes. */
    end() {
      input.close();
    },
    /** Reading the agent's output fails, while the agent itself may still run. */
    break_output() {
      input.error(new Error('the output read failed'));
    },
    prompt(
      text = 'hello',
      selection_change: { model: string; reasoning_effort: string | null } | null = null,
      turn_number = 1,
    ) {
      const content = text_message_content(text);
      return child.write_prompt({ conversation_id: 'scripted', turn_number }, content, {
        sender_label: 'Owner',
        sender_content: content,
        mode: PromptDeliveryMode.queue,
        selection_change,
      });
    },
  };
}
/** The replies an ordinary session gives. The prompt reply waits for the test. */
const ordinary = (method: string): Answer =>
  method === 'session/prompt'
    ? null
    : {
        result:
          method === 'initialize'
            ? { protocolVersion: 1 }
            : method === 'session/new'
              ? NEW_SESSION
              : { configOptions: NEW_SESSION.configOptions },
      };
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
const turn_ended = (peer: ReturnType<typeof scripted>) =>
  peer.events.some((event) => event instanceof TurnEnded);

// A moved Manager home must send the retained session and the relocated path in one request.
test('a relocated session keeps agent defaults and requests rebind if the agent exits while idle', async () => {
  const peer = scripted({ use_agent_defaults: true }, (method) =>
    method === 'session/load' ? { result: {} } : ordinary(method),
  );
  const start = new ResolvedConversationStart({
    ...peer.resolved,
    workspace_folder: '/private/files/managers/m_manager',
  });
  try {
    await peer.child.start(start, { vendor_session_cursor: SESSION });
    expect(peer.requests('session/load')).toMatchObject([
      { params: { sessionId: SESSION, cwd: start.workspace_folder } },
    ]);
    expect(peer.requests('session/new')).toEqual([]);
    await peer.prompt();
    expect(peer.requests('session/set_config_option')).toEqual([]);
    peer.reply('session/prompt', { result: { stopReason: 'end_turn' } });
    await peer.ended;
    peer.end();
    await tick();
    const refused = await peer.prompt('next', null, 2).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(NeedsRebind);
    expect((refused as NeedsRebind).failed_child_recovery).toBe(true);
    expect(peer.requests('session/prompt')).toHaveLength(1);
  } finally {
    await peer.child.stop();
  }
});

// Risk: the wire fails for a reason other than the agent dying while the prompt's write is in the
// stream. The agent may already have the prompt, so a rebind would send it twice.
test('a prompt whose write began when the wire failed is not handed to a fresh child', async () => {
  const held = Promise.withResolvers<void>();
  const peer = scripted({}, ordinary, { hold_prompt_write: held.promise });
  await peer.child.start(peer.resolved, { vendor_session_cursor: null });
  const prompt = peer.prompt().catch((error: unknown) => error);
  await tick();
  peer.break_output();
  const failure = await prompt;
  expect(failure).toBeInstanceOf(PromptWriteFailed);
  expect(failure).not.toBeInstanceOf(NeedsRebind);
  held.resolve();
  await peer.child.stop();
});

// Risk: a model's effort is set against the previous model's options, or before the model.
test('start sets the model, then the effort the new model offers', async () => {
  const peer = scripted({}, (method) => {
    if (method === 'session/new')
      return {
        result: { sessionId: SESSION, configOptions: [MODEL_OPTION('plain', ['plain', 'deep'])] },
      };
    if (method === 'session/set_config_option')
      return {
        result: {
          configOptions: [
            MODEL_OPTION('deep', ['plain', 'deep']),
            EFFORT_OPTION('medium', ['medium', 'xhigh']),
          ],
        },
      };
    return ordinary(method);
  });
  const start = new ResolvedConversationStart({
    ...peer.resolved,
    model: 'deep',
    reasoning_effort: 'xhigh',
  });
  await peer.child.start(start, { vendor_session_cursor: null });
  expect(
    peer
      .requests('session/set_config_option')
      .map((message) => 'params' in message && message.params),
  ).toEqual([
    { configId: 'model', sessionId: SESSION, value: 'deep' },
    { configId: 'thought_level', sessionId: SESSION, value: 'xhigh' },
  ]);
  await peer.child.stop();
});

// A refused effort must restore the model or retire the child with the original error.
test('a refused effort rolls back the model or requires a fresh child', async () => {
  const options = (model: string) => [
    MODEL_OPTION(model, ['plain', 'deep']),
    EFFORT_OPTION('medium', ['medium']),
  ];
  for (const can_restore of [true, false]) {
    const peer = scripted({}, (method, params) => {
      if (method === 'session/new')
        return { result: { sessionId: SESSION, configOptions: options('plain') } };
      if (method !== 'session/set_config_option') return ordinary(method);
      const { configId, value } = params as { configId: string; value: string };
      if (configId === 'thought_level')
        return { error: { code: -32602, message: `${value} is not offered` } };
      return value === 'deep' || can_restore
        ? { result: { configOptions: options(value) } }
        : { error: { code: -32602, message: 'the model cannot change now' } };
    });
    await peer.child.start(new ResolvedConversationStart({ ...peer.resolved, model: 'plain' }), {
      vendor_session_cursor: null,
    });
    const refused = await peer
      .prompt('hello', { model: 'deep', reasoning_effort: 'xhigh' })
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(PromptWriteRefused);
    expect((refused as Error).message).toBe('xhigh is not offered');
    expect(peer.requests('session/set_config_option')).toMatchObject([
      { params: { configId: 'model', value: 'deep' } },
      { params: { configId: 'thought_level', value: 'xhigh' } },
      { params: { configId: 'model', value: 'plain' } },
    ]);
    if (!can_restore) {
      const next = await peer.prompt().catch((error: unknown) => error);
      expect(next).toBeInstanceOf(NeedsRebind);
      expect((next as NeedsRebind).failed_child_recovery).toBe(true);
    }
    expect(peer.requests('session/prompt')).toHaveLength(0);
    await peer.child.stop();
  }
});

// An empty load is a valid ACP reply even when the requested Hermes session is gone.
test('Hermes requires exact session provenance before it can select a model', async () => {
  const loaded = (id: string) => ({
    _meta: { hermes: { sessionProvenance: { acpSessionId: SESSION, currentHermesSessionId: id } } },
    models: { currentModelId: 'plain', availableModels: [{ modelId: 'family', name: 'Family' }] },
  });
  for (const id of [null, 'other', SESSION]) {
    const peer = scripted({ session_models }, (method) =>
      method === 'session/load' ? { result: id === null ? {} : loaded(id) } : ordinary(method),
    );
    const start = peer.child.start(peer.resolved, { vendor_session_cursor: SESSION });
    if (id === SESSION) {
      await start;
      expect(peer.requests('session/set_model')).toMatchObject([
        { params: { sessionId: SESSION, modelId: 'family' } },
      ]);
    } else {
      await expect(start).rejects.toThrow('could not confirm the requested session');
      expect(peer.requests('session/set_model')).toEqual([]);
    }
    expect(peer.requests('session/new')).toEqual([]);
    await peer.child.stop();
  }
});

// Hook requires_sign_in. Risk: a signed-out agent reads as a lost session (retried forever) or
// as an unexplained failure.
test('a signed-out agent fails its start and its prompt with the flavor sign-in text', async () => {
  const requires_sign_in = (error: unknown) =>
    error instanceof RequestError && error.code === -32000 ? 'Scripted is not signed in.' : null;
  const signed_out = { error: { code: -32000, message: 'Authentication required' } };
  const at_start = scripted({ requires_sign_in }, (method) =>
    method === 'session/new' ? signed_out : ordinary(method),
  );
  const failure = await at_start.child
    .start(at_start.resolved, { vendor_session_cursor: null })
    .catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(BackendSpawnFailed);
  expect((failure as Error).message).toBe('Scripted is not signed in.');
  vi.restoreAllMocks();
  const mid_session = scripted({ requires_sign_in }, ordinary);
  await mid_session.child.start(mid_session.resolved, { vendor_session_cursor: null });
  await mid_session.prompt();
  mid_session.reply('session/prompt', signed_out);
  const ended = await mid_session.ended;
  expect([ended.ending, ended.error_summary]).toEqual(['failed', 'Scripted is not signed in.']);
  await mid_session.child.stop();
});

// Hook watch_prompt_outcome. Risk: an agent that reports its API error as text plus end_turn
// shows the turn as completed. The watch must be taken before the prompt reaches the agent, or a
// fast failure is already in its baseline.
test('an end_turn the outcome watch reads as failed ends the turn failed and reusable', async () => {
  const order: string[] = [];
  let peer!: ReturnType<typeof scripted>;
  peer = scripted(
    {
      watch_prompt_outcome(session_id) {
        order.push(`watch ${session_id} after ${peer.requests('session/prompt').length} prompts`);
        return { failure: async () => 'quota reached' };
      },
    },
    ordinary,
  );
  await peer.child.start(peer.resolved, { vendor_session_cursor: null });
  await peer.prompt();
  peer.reply('session/prompt', { result: { stopReason: 'end_turn' } });
  const ended = await peer.ended;
  expect([ended.ending, ended.error_summary, ended.child_disposition]).toEqual([
    'failed',
    'quota reached',
    'reusable',
  ]);
  expect(order).toEqual([`watch ${SESSION} after 0 prompts`]);
  await peer.child.stop();
});

// Hook prompt_inactivity_timeout_ms. Risks: a hung agent holds the conversation forever; a person
// answering slowly, or the tool they just allowed, is killed for silence; a tool call the agent
// never closes turns the limit off; the hung child takes the next prompt.
test('a silent agent fails its turn and its child; an allowed tool call holds the clock for a bounded time', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const peer = scripted({ prompt_inactivity_timeout_ms: 1000 }, ordinary);
  await peer.child.start(peer.resolved, { vendor_session_cursor: null });
  await peer.prompt();
  peer.ask('notes');
  await vi.advanceTimersByTimeAsync(5000);
  expect(turn_ended(peer)).toBe(false);
  expect(await peer.child.answer_permission_ask('notes:1', 'allow')).toBe('applied');
  // The agent now runs the allowed tool and never reports it finished.
  await vi.advanceTimersByTimeAsync(OPEN_TOOL_CALL_SILENCE_LIMITS * 1000);
  expect(turn_ended(peer)).toBe(false);
  await vi.advanceTimersByTimeAsync(1000);
  expect(turn_ended(peer)).toBe(true);
  const ended = await peer.ended;
  expect([ended.ending, ended.child_disposition]).toEqual(['failed', 'broken']);
  expect(ended.error_summary).toContain(
    `sent nothing for ${OPEN_TOOL_CALL_SILENCE_LIMITS + 1} seconds`,
  );
  expect(peer.requests('$/cancel_request')).toHaveLength(1);
  await expect(peer.prompt()).rejects.toBeInstanceOf(NeedsRebind);
  await peer.child.stop();
});

// Risks: a tool call that arrives already finished after its ask was allowed stays open, holding
// the silence clock and finishing a second time at turn end; a refused ask holds the clock for a
// tool that never runs and finishes a tool call that was never shown.
test('a tool call is open only while the agent runs it', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const peer = scripted({ prompt_inactivity_timeout_ms: 1000 }, ordinary);
  await peer.child.start(peer.resolved, { vendor_session_cursor: null });
  await peer.prompt();
  peer.ask('allowed', ['/work/notes.txt']);
  await tick();
  expect(peer.events.find((event) => event instanceof PermissionAskRaised)?.ask).toMatchObject({
    detail: 'Access: edit\nFile: /work/notes.txt',
    options: [
      { option_id: 'plan_bypass', option_kind: 'allow_plan_bypass' },
      { option_id: 'allow', option_kind: 'allow_once' },
      { option_id: 'deny', option_kind: 'reject_once' },
    ],
  });
  expect(await peer.child.answer_permission_ask('allowed:1', 'invented')).toBe('refused');
  expect(await peer.child.answer_permission_ask('allowed:1', 'allow')).toBe('applied');
  peer.update({
    sessionUpdate: 'tool_call',
    toolCallId: 'allowed',
    title: 'Edit allowed',
    status: 'completed',
  });
  peer.ask('denied', []);
  await tick();
  expect(peer.events.findLast((event) => event instanceof PermissionAskRaised)?.ask).toMatchObject({
    detail: expect.stringContaining('did not specify a target'),
    options: [{ option_id: 'deny' }],
    // Hidden from people. The home lets only Dangerous mode choose one.
    withheld_options: [
      { option_id: 'plan_bypass', option_kind: 'allow_plan_bypass' },
      { option_id: 'allow', option_kind: 'allow_once' },
    ],
  });
  expect(await peer.child.answer_permission_ask('denied:2', 'invented')).toBe('refused');
  expect(await peer.child.answer_permission_ask('denied:2', 'deny')).toBe('applied');
  // Nothing is open, so one limit of silence ends the turn.
  await vi.advanceTimersByTimeAsync(1000);
  const ended = await peer.ended;
  expect(ended.ending).toBe('failed');
  expect(peer.events.filter((event) => event instanceof ToolCallFinished)).toMatchObject([
    { tool_call_id: 'allowed', tool_call_status: 'completed' },
  ]);
  await peer.child.stop();
});

// Risk: idle ACP activity and asks disappeared. The existing peer only proved prompted turns.
// One in-memory peer proves admission, shared ownership, and an explicit truthful ending.
test('unsolicited ACP activity and permission share an admitted turn until explicit cancellation', async () => {
  const token = { conversation_id: 'scripted', turn_number: 2 };
  const start_agent_turn = vi.fn(async (_reason: string, _signal?: AbortSignal) => token);
  const peer = scripted({}, ordinary, { start_agent_turn });
  await peer.child.start(peer.resolved, { vendor_session_cursor: null });
  peer.update({ sessionUpdate: 'usage_update', used: 12, size: 100 });
  peer.update({ sessionUpdate: 'available_commands_update', availableCommands: [] });
  await tick();
  expect(start_agent_turn).not.toHaveBeenCalled();
  peer.update({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: 'I woke up.' },
  });
  peer.update({
    sessionUpdate: 'agent_thought_chunk',
    content: { type: 'text', text: 'Next step' },
  });
  peer.update({
    sessionUpdate: 'tool_call',
    toolCallId: 'edit',
    title: 'Edit',
    status: 'in_progress',
  });
  peer.ask('edit');
  await vi.waitFor(() =>
    expect(peer.events.some((event) => event instanceof PermissionAskRaised)).toBe(true),
  );
  expect(start_agent_turn).toHaveBeenCalledOnce();
  expect(start_agent_turn.mock.calls[0]?.[0]).toBe('Scripted sent activity without a prompt');
  expect(peer.requests('session/prompt')).toHaveLength(0);
  expect(turn_ended(peer)).toBe(false);
  // Usage checkpoints unsolicited output before Stop revokes in-turn callbacks. It does
  // not claim that the native turn ended, and Stop must not duplicate the persisted text.
  peer.update({ sessionUpdate: 'usage_update', used: 30, size: 100 });
  await vi.waitFor(() =>
    expect(peer.events.some((event) => event instanceof AgentMessageCompleted)).toBe(true),
  );
  expect(turn_ended(peer)).toBe(false);
  expect(start_agent_turn).toHaveBeenCalledOnce();
  await peer.child.answer_permission_ask('edit:1', 'deny');
  await peer.child.cancel_running_turn();
  expect((await peer.ended).ending).toBe('interrupted');
  expect(peer.events.filter((event) => event instanceof TurnEnded)).toHaveLength(1);
  expect(peer.events.filter((event) => event instanceof AgentMessageCompleted)).toEqual([
    new AgentMessageCompleted({ content: text_message_content('I woke up.') }),
  ]);
  expect(peer.tokens.filter((value) => value !== null).every((value) => value === token)).toBe(
    true,
  );
  await peer.child.stop();
});

// Risk: an agy timer neither kept its child nor met the Ticket rule, its end started a turn, or
// its fires joined one open turn until silence retired the child (agy sends no run end). Shapes from recorded agy 1.5.30 runs: the schedule call stays in progress
// while the schedule lives, a fire is plain activity, and the call completes when the schedule ends.
test('an open schedule call keeps a timer, each quiet fire is its own turn, and its end frees it', async () => {
  let number = 1;
  const start_agent_turn = vi.fn(
    async (_reason: string, _signal?: AbortSignal, _options?: { native_timer: boolean }) => ({
      conversation_id: 'scripted',
      turn_number: ++number,
    }),
  );
  const quiet = 40;
  const peer = scripted(
    { schedules_native_timer: antigravity_schedules_native_timer, agent_turn_quiet_end_ms: quiet },
    ordinary,
    { start_agent_turn },
  );
  await peer.child.start(peer.resolved, { vendor_session_cursor: null });
  const timers = () =>
    peer.events
      .filter((event) => event instanceof NativeTimersReported)
      .map((event) => event.timers_can_fire);
  const endings = () =>
    peer.events
      .filter((event) => event instanceof TurnEnded)
      .map((event) => `${event.ending}/${event.child_disposition}`);
  const schedule = {
    toolCallId: 'schedule',
    title: 'Run schedule',
    kind: 'other' as const,
    rawInput: { CronExpression: '* * * * *', IsDaemon: true, Prompt: 'Write FIRED' },
  };
  // A sub-agent launch also has a Prompt. It is no timer, and while it runs the turn stays open.
  const subagent = {
    toolCallId: 'subagent',
    title: 'Run subagent',
    rawInput: { Prompt: 'Look around', Role: 'Probe', TypeName: 'self' },
  };
  peer.update({ sessionUpdate: 'tool_call', status: 'in_progress', ...subagent });
  peer.update({ sessionUpdate: 'tool_call', status: 'in_progress', ...schedule });
  await vi.waitFor(() => expect(timers()).toEqual([true]));
  expect(start_agent_turn.mock.calls[0]?.[2]).toEqual({ native_timer: false });
  await new Promise((resolve) => setTimeout(resolve, quiet * 3));
  expect(endings()).toEqual([]);
  // The open schedule call does not hold a quiet turn.
  peer.update({ sessionUpdate: 'tool_call_update', status: 'completed', ...subagent });
  await vi.waitFor(() => expect(endings()).toEqual(['completed/reusable']));

  for (const fire of [1, 2]) {
    peer.update({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: `FIRED ${fire}` },
    });
    await vi.waitFor(() => expect(start_agent_turn).toHaveBeenCalledTimes(fire + 1));
    expect(start_agent_turn.mock.calls[fire]?.[2]).toEqual({ native_timer: true });
    await vi.waitFor(() => expect(endings()).toHaveLength(fire + 1));
  }
  expect(endings()).toEqual(Array(3).fill('completed/reusable'));
  expect(
    peer.events
      .filter((event) => event instanceof AgentMessageCompleted)
      .map((event) => JSON.stringify(event.content)),
  ).toEqual([expect.stringContaining('FIRED 1'), expect.stringContaining('FIRED 2')]);
  expect(timers()).toEqual([true, true, true]);

  // The schedule ends outside any turn. That frees the slot and starts no turn.
  // agy can send that end twice.
  peer.update({ sessionUpdate: 'tool_call_update', status: 'completed', ...schedule });
  peer.update({ sessionUpdate: 'tool_call_update', status: 'completed', ...schedule });
  await vi.waitFor(() => expect(timers()).toEqual([true, true, true, false]));
  await tick();
  expect(start_agent_turn).toHaveBeenCalledTimes(3);
  await peer.child.stop();
});

// Risk: a busy core can refuse admission. No unowned permission or event can escape that refusal.
test('refused idle admission cancels a permission without inventing a turn', async () => {
  const start_agent_turn = vi.fn(async () => null);
  const peer = scripted({}, ordinary, { start_agent_turn });
  await peer.child.start(peer.resolved, { vendor_session_cursor: null });
  peer.ask('refused');
  await vi.waitFor(() =>
    expect(peer.writes.some((value) => 'id' in value && value.id === 'ask-refused')).toBe(true),
  );
  expect(peer.writes.at(-1)).toMatchObject({ result: { outcome: { outcome: 'cancelled' } } });
  expect(
    peer.events.some((event) => event instanceof PermissionAskRaised || event instanceof TurnEnded),
  ).toBe(false);
  await peer.child.stop();
});

// Risk: ACP has no idle prompt response. A broken stream must still end an admitted turn once.
test('an unsolicited turn fails when the ACP stream ends', async () => {
  const peer = scripted({}, ordinary, {
    start_agent_turn: async () => ({ conversation_id: 'scripted', turn_number: 2 }),
  });
  await peer.child.start(peer.resolved, { vendor_session_cursor: null });
  peer.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Wake' } });
  await vi.waitFor(() =>
    expect(peer.events.some((event) => event instanceof AgentMessageDelta)).toBe(true),
  );
  peer.end();
  expect(await peer.ended).toMatchObject({ ending: 'failed', child_disposition: 'broken' });
  expect(peer.events.filter((event) => event instanceof TurnEnded)).toHaveLength(1);
  await vi.waitFor(() =>
    expect(peer.events.some((event) => event instanceof BackendStreamEnded)).toBe(true),
  );
  expect(peer.tokens.at(-1)).toBe(null);
  await peer.child.stop();
});

// Risk: shutdown can interrupt the core's receipt wait before it admits an unsolicited turn.
// Reuse the peer to prove stop cancels that wait instead of leaving the ACP reader parked.
test('shutdown cancels pending unsolicited admission', async () => {
  let admission_signal: AbortSignal | undefined;
  const start_agent_turn = vi.fn((_reason: string, signal?: AbortSignal) => {
    admission_signal = signal;
    return new Promise<null>((resolve) =>
      signal?.addEventListener('abort', () => resolve(null), { once: true }),
    );
  });
  const peer = scripted({}, ordinary, { start_agent_turn });
  await peer.child.start(peer.resolved, { vendor_session_cursor: null });
  peer.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Wake' } });
  await vi.waitFor(() => expect(start_agent_turn).toHaveBeenCalledOnce());
  await peer.child.stop();
  expect(admission_signal?.aborted).toBe(true);
  expect(turn_ended(peer)).toBe(false);
});

// Risk: an async command's tool stays open after its prompt ends. Ordinary finishing formerly
// hid the live task, and its late completion formerly vanished or opened a spurious agent turn.
// Reuse the peer for the prompted-to-background boundary and the late idle completion.
test('only unfinished async tools become background tasks and late completion needs no turn', async () => {
  const start_agent_turn = vi.fn(async () => null);
  const peer = scripted(
    {
      background_task_description: (update) =>
        update.sessionUpdate === 'tool_call' ? update.title : null,
    },
    ordinary,
    { start_agent_turn },
  );
  await peer.child.start(peer.resolved, { vendor_session_cursor: null });
  await peer.prompt();
  peer.update({
    sessionUpdate: 'tool_call',
    toolCallId: 'short',
    title: 'Short async command',
    status: 'in_progress',
  });
  peer.update({ sessionUpdate: 'tool_call_update', toolCallId: 'short', status: 'completed' });
  peer.update({
    sessionUpdate: 'tool_call',
    toolCallId: 'long',
    title: 'Long async command',
    status: 'in_progress',
  });
  peer.reply('session/prompt', { result: { stopReason: 'end_turn' } });
  await peer.ended;
  expect(peer.events.filter((event) => event instanceof BackgroundTaskStarted)).toEqual([
    new BackgroundTaskStarted({ task_id: 'long', task_description: 'Long async command' }),
  ]);
  expect(
    peer.events
      .filter((event) => event instanceof ToolCallFinished)
      .map((event) => event.tool_call_id),
  ).toEqual(['short', 'long']);
  expect(peer.events.some((event) => event instanceof BackgroundTaskEnded)).toBe(false);
  peer.update({ sessionUpdate: 'tool_call_update', toolCallId: 'long', status: 'completed' });
  await vi.waitFor(() =>
    expect(peer.events.some((event) => event instanceof BackgroundTaskEnded)).toBe(true),
  );
  expect(peer.events.at(-1)).toEqual(
    new BackgroundTaskEnded({ task_id: 'long', task_status: 'completed' }),
  );
  expect(peer.tokens.at(-1)).toBe(null);
  expect(start_agent_turn).not.toHaveBeenCalled();
  expect(peer.events.filter((event) => event instanceof TurnEnded)).toHaveLength(1);
  await peer.child.stop();
});

// Session updates have no turn ID. No new prompt can safely reuse an unanswered connection.
test('an unanswered Stop retires the wire before the next write', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const start_agent_turn = vi.fn(async () => null);
  const peer = scripted({}, ordinary, { start_agent_turn });
  try {
    await peer.child.start(peer.resolved, { vendor_session_cursor: null });
    await peer.prompt('first');
    peer.update({ sessionUpdate: 'tool_call', toolCallId: 'old', title: 'Old', status: 'pending' });
    await tick();
    const stop = peer.child.cancel_running_turn();
    await vi.advanceTimersByTimeAsync(15_001);
    expect(await stop).toBe('unconfirmed');
    await expect(peer.prompt('second', null, 2)).rejects.toBeInstanceOf(NeedsRebind);
    // Frames already read before close can reach the callbacks after retirement.
    const count = peer.events.length;
    await peer.callbacks.session_update!({
      sessionId: SESSION,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OLD' } },
    });
    await peer.callbacks.session_update!({
      sessionId: SESSION,
      update: { sessionUpdate: 'tool_call_update', toolCallId: 'old', status: 'completed' },
    });
    const late = await peer.callbacks.request_permission!(
      { sessionId: SESSION, toolCall: { toolCallId: 'old' }, options: [] },
      'old',
    );
    expect(await late.answer).toEqual({ outcome: { outcome: 'cancelled' } });
    expect(peer.events).toHaveLength(count);
    expect(peer.requests('session/prompt')).toHaveLength(1);
    expect(peer.events.filter((event) => event instanceof ToolCallFinished)).toMatchObject([
      { tool_call_id: 'old', tool_call_status: 'failed' },
    ]);
    expect(peer.tokens.some((token) => token?.turn_number === 2)).toBe(false);
    expect(start_agent_turn).not.toHaveBeenCalled();
  } finally {
    await peer.child.stop();
  }
});

// The response gate orders incoming frames, but cannot delay an outgoing prompt.
test('a delayed report releases one write and a failed report blocks further writes', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const publication = Promise.withResolvers<void>();
  const failed = Promise.withResolvers<void>();
  const reporting = Promise.withResolvers<void>();
  const peer = scripted({}, ordinary, {
    publication: vi
      .fn()
      .mockReturnValueOnce(publication.promise)
      .mockImplementationOnce(() => {
        reporting.resolve();
        return failed.promise;
      }),
  });
  try {
    await peer.child.start(peer.resolved, { vendor_session_cursor: null });
    await peer.prompt();
    const stop = peer.child.cancel_running_turn();
    await vi.advanceTimersByTimeAsync(14999);
    peer.reply('session/prompt', { result: { stopReason: 'cancelled' } });
    await peer.ended;
    await vi.advanceTimersByTimeAsync(2);
    const result = await stop;
    if (typeof result !== 'object') throw new Error('Expected pending publication');
    const next = peer.prompt('next', null, 2);
    await tick();
    expect(peer.requests('session/prompt')).toHaveLength(1);
    publication.resolve();
    expect(await result.completion).toBe('published');
    await next;
    expect(peer.requests('session/prompt')).toHaveLength(2);
    expect(peer.requests('session/cancel')).toHaveLength(1);
    expect(peer.events.filter((event) => event instanceof TurnEnded)).toHaveLength(1);

    // A pending ask_question must finish before the second report, even if publication fails.
    peer.update({
      sessionUpdate: 'tool_call',
      toolCallId: 'ask',
      title: 'Run ask_question',
      kind: 'other',
      status: 'in_progress',
    });
    peer.update({ sessionUpdate: 'tool_call_update', toolCallId: 'ask', status: 'pending' });
    peer.reply('session/prompt', { result: { stopReason: 'end_turn' } });
    await reporting.promise;
    expect(peer.events.at(-1)).toBeInstanceOf(TurnEnded);
    const finished = peer.events.findIndex((event) => event instanceof ToolCallFinished);
    expect(peer.events[finished]).toMatchObject({
      tool_call_id: 'ask',
      tool_call_status: 'completed',
    });
    expect(finished).toBe(peer.events.length - 2);
    const secondStop = peer.child.cancel_running_turn();
    failed.reject(new Error('report failed'));
    expect(await secondStop).toBe('publication_failed');
    await expect(peer.prompt('third', null, 3)).rejects.toThrow('previous turn report failed');
    expect(peer.requests('session/cancel')).toHaveLength(1);
    expect(peer.requests('session/prompt')).toHaveLength(2);
  } finally {
    publication.resolve();
    failed.resolve();
    await peer.child.stop();
  }
});
