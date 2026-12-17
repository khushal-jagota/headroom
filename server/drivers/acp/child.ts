/** One ACP agent child and session behind the conversation core's fixed backend contract. */
import { check_session_continuity } from '../../conversation/backends/session.ts';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { PROTOCOL_VERSION } from '@agentclientprotocol/sdk/unstable';
import type {
  ContentBlock,
  LoadSessionResponse,
  InitializeResponse,
  NewSessionResponse,
  PromptResponse,
  SessionNotification,
} from '@agentclientprotocol/sdk/unstable';
import {
  BackendAdapterError,
  BackendStreamEnded,
  BackendPromptAccepted,
  BackendSpawnFailed,
  BackendSteerRefused,
  NativeTimersReported,
  NeedsRebind,
  PermissionAnswerWriteFailed,
  PromptWriteFailed,
  PromptWriteRefused,
  SessionLoadFailed,
  UserInputAnswerWriteFailed,
  VendorSessionCursorRebound,
} from '../../conversation/backends/contracts.ts';
import type {
  BackendChild,
  BackendChildFactory,
  CancellationResult,
  PendingCancellation,
  BackendEventSink,
  BackendSteerOutcome,
  TurnToken,
} from '../../conversation/backends/contracts.ts';
import {
  AnswerFate,
  PromptDeliveryRefusalReason,
  WorkspacePathPolicy,
} from '../../conversation/contracts.ts';
import type { ResolvedConversationStart } from '../../conversation/contracts.ts';
import {
  ComposedMessageDoesNotContainSenderContent,
  MessageText,
  message_content_starts_with_command,
  sender_labeled_composed_message_content,
  text_message_content,
} from '../../conversation/message_content.ts';
import type { MessageContent } from '../../conversation/message_content.ts';
import type { ConversationMessageFiles } from '../../conversation/message_files.ts';
import type { LocalChildIdentity } from '../../conversation/local_child_contracts.ts';
import type { OwnedChildProcesses, StopOptions } from '../../lifecycle/contracts.ts';
import type { WorkerSupervisionRuntime } from '../../worker_supervision/runtime.ts';
import { CANCELLED_TURN_ENDING_TIMEOUT_SECONDS } from '../../conversation/runtime/configuration.ts';
import { observe_promise } from '../../core/promise_observer.ts';
import { Deferred } from '../../core/deferred.ts';
import { AcpLauncher } from './client.ts';
import type { AcpClient } from './client.ts';
import { AVAILABLE_COMMANDS_WAIT_TIMEOUT_SECONDS } from './configuration.ts';
import { acp_child_environment } from './environment.ts';
import { AcpEvents } from './events.ts';
import type { AcpTurn } from './events.ts';
import type { AcpFlavor, AcpLaunch } from './flavor.ts';
import { AcpMessages } from './messages.ts';
import {
  AcpSessionConfiguration,
  ConfigurationNotApplied,
  acp_error_text,
} from './session_configuration.ts';

interface PromptReceipt {
  turn: AcpTurn;
  timing: { reply?: number; settled?: number; published?: number; cancelled?: number };
  confirmed: boolean;
  publication: Promise<CancellationResult>;
}
type PromptOptions = Parameters<BackendChild['write_prompt']>[2];
/** The core's canonical automatic compaction request, sent as the agent's own command. */
const COMPACT_COMMAND = 'compact';

export interface AcpChildDependencies {
  readonly child_processes: OwnedChildProcesses;
  readonly worker_supervision: WorkerSupervisionRuntime;
}
export class AcpBackendChild implements BackendChild {
  readonly stop_outside_lock = false;
  private readonly flavor: AcpFlavor;
  private resolved_start: ResolvedConversationStart;
  private readonly sink: BackendEventSink;
  private readonly launcher: AcpLauncher;
  private readonly messages: AcpMessages;
  private readonly events: AcpEvents;
  private client: AcpClient | null = null;
  private configuration: AcpSessionConfiguration | null = null;
  private stopped = false;
  private ready = false;
  process_session_identity?: string;
  // The reporter clears events.turn before its final writes. Keep the receipt through Stop.
  private last_prompt: PromptReceipt | null = null;
  private quarantined = false;
  private readonly shutdown = new AbortController();
  constructor(
    flavor: AcpFlavor,
    dependencies: AcpChildDependencies,
    options: {
      resolved_start: ResolvedConversationStart;
      event_sink: BackendEventSink;
      message_files: ConversationMessageFiles;
    },
  ) {
    this.flavor = flavor;
    this.launcher = new AcpLauncher(dependencies.child_processes, dependencies.worker_supervision, {
      label: flavor.label,
      custody_sink: options.event_sink,
    });
    this.resolved_start = options.resolved_start;
    this.sink = options.event_sink;
    this.messages = new AcpMessages(options.message_files, options.resolved_start.conversation_id);
    this.events = new AcpEvents(this.sink, this.messages, flavor, (error) => this.log(error));
  }
  async start(
    resolved_start: ResolvedConversationStart,
    options: { vendor_session_cursor: string | null },
  ): Promise<void> {
    if (resolved_start.workspace_path_policy === WorkspacePathPolicy.executor_default)
      throw new BackendSpawnFailed('executor workspace requires native resolution');
    if (this.stopped) throw new BackendSpawnFailed('this child is being shut down');
    this.resolved_start = resolved_start;
    let launch: AcpLaunch;
    try {
      launch = await this.flavor.launch(resolved_start);
    } catch (error) {
      if (error instanceof BackendAdapterError) throw error;
      throw new BackendSpawnFailed(acp_error_text(error), { cause: error });
    }
    const environment = acp_child_environment(
      launch.environment_overrides,
      resolved_start,
      launch.inherited_environment,
    );
    const cursor = options.vendor_session_cursor;
    if (cursor !== null && this.flavor.check_resume)
      await check_session_continuity(() =>
        this.flavor.check_resume!(cursor, environment, resolved_start),
      );
    try {
      const client = await this.launcher.start({ argv: launch.argv, environment }, resolved_start, {
        session_update: async (params) => {
          if (this.quarantined || this.stopped) return;
          // session/load replays old schedule calls. Their timers died with the old process.
          if (this.ready && (await this.events.take_native_timer_update(params.update))) return;
          if (await this.events.take_background_update(params.update)) return;
          await this.admit_agent_activity(params.update.sessionUpdate);
          await this.events.session_update(params);
        },
        request_permission: async (params, id) => {
          if (this.quarantined || this.stopped)
            return { answer: Promise.resolve({ outcome: { outcome: 'cancelled' as const } }) };
          await this.admit_agent_activity('permission');
          return this.events.request_permission(params, id);
        },
        log: (error) => this.log(error),
      });
      this.client = client;
      const config = new AcpSessionConfiguration(client, this.flavor);
      this.configuration = config;
      void client.closed
        .then(async () => {
          if (this.stopped || this.quarantined) return;
          await this.events.turn?.ending_reporter?.catch((error) => this.log(error));
          if (!this.stopped) await this.sink.report(null, new BackendStreamEnded());
        })
        .catch((error) => this.log(error));
      let initialized: InitializeResponse;
      try {
        initialized = await client.request('initialize', {
          protocolVersion: PROTOCOL_VERSION,
          clientInfo: { name: 'panels', title: 'Panels', version: '2.0.0' },
        });
      } catch (error) {
        throw new BackendSpawnFailed(this.start_failure_text(error), { cause: error });
      }
      this.require_running();
      const binding = new Deferred<void>();
      try {
        let response: NewSessionResponse | LoadSessionResponse;
        try {
          response = await client.request(
            cursor === null ? 'session/new' : 'session/load',
            cursor === null
              ? { cwd: resolved_start.workspace_folder, mcpServers: [] }
              : { cwd: resolved_start.workspace_folder, sessionId: cursor, mcpServers: [] },
            { after_response: () => binding.promise },
          );
        } catch (error) {
          // A signed-out agent did not start. Any other refusal lost this session.
          if (this.flavor.requires_sign_in?.(error))
            throw new BackendSpawnFailed(this.start_failure_text(error), { cause: error });
          throw new SessionLoadFailed(this.start_failure_text(error), { cause: error });
        }
        if (cursor === null) {
          const session_id = (response as NewSessionResponse).sessionId;
          config.bind(session_id, response);
          await this.sink.report(
            null,
            new VendorSessionCursorRebound({ vendor_session_cursor: session_id }),
          );
        } else config.bind(cursor, response);
      } finally {
        binding.resolve();
      }
      this.require_running();
      if (!this.flavor.use_agent_defaults) await config.start_values(resolved_start);
      const agent = initialized.agentInfo;
      if (
        this.launcher.stop_requires_empty_group &&
        agent &&
        this.flavor.turn_ends_with_process?.(agent)
      ) {
        this.process_session_identity = createHash('sha256')
          .update(
            JSON.stringify([
              resolved_start.backend_key,
              resolved_start.workspace_folder,
              config.bound_session(),
              agent.name,
              agent.version,
            ]),
          )
          .digest('hex');
      }
      this.ready = true;
    } catch (error) {
      try {
        await this.stop();
      } catch {
        // The launcher reports its cleanup failure once and preserves startup's error.
      }
      throw error;
    }
  }
  /** The signed-out text, or the agent's own with its standard error tail. */
  private start_failure_text(error: unknown): string {
    const signed_out = this.flavor.requires_sign_in?.(error);
    if (signed_out) return signed_out;
    const why = acp_error_text(error);
    const tail = this.launcher.standard_error_tail()?.trim();
    return tail ? `${why}: ${tail}` : why;
  }
  private require_running(): void {
    if (this.stopped) throw new PromptWriteFailed('this child is being shut down');
  }
  /** Session metadata and session/load replay are not fresh agent activity. */
  private async admit_agent_activity(
    kind: SessionNotification['update']['sessionUpdate'] | 'permission',
  ): Promise<void> {
    if (!this.ready || this.stopped || this.quarantined || this.events.turn !== null) return;
    if (
      ![
        'agent_message_chunk',
        'agent_thought_chunk',
        'plan',
        'tool_call',
        'tool_call_update',
        'permission',
      ].includes(kind)
    )
      return;
    const client = this.client;
    const config = this.configuration;
    if (!client || !config || config.wire_ended) return;
    const signal = AbortSignal.any([this.shutdown.signal, client.signal]);
    // The Ticket rule decides whether a timer may start work. Here any such activity can be one.
    const native_timer = this.events.scheduled_native_timer;
    const token = await this.sink.start_agent_turn?.(
      `${this.flavor.label} sent activity without a prompt`,
      signal,
      { native_timer },
    );
    if (!token || signal.aborted) return;
    // A sweep that ran while the Ticket rule refused timers freed the slot. Take it again.
    if (this.events.native_timers_can_fire)
      await this.sink.report(null, new NativeTimersReported({ timers_can_fire: true }));
    const outcome = new Deferred<PromptResponse>();
    const failed = () => outcome.reject(signal.reason);
    signal.addEventListener('abort', failed, { once: true });
    const turn = this.events.begin(
      token,
      {
        written: Promise.resolve(),
        write_started: () => false,
        response: outcome.promise,
        cancel: (reason) => outcome.reject(reason),
      },
      null,
      outcome,
    );
    turn.ending_reporter = this.events
      .report_ending(turn, {
        standard_error_tail: () => this.launcher.standard_error_tail(),
        wire_ended: () => config.wire_ended,
        break_wire: (cause) => config.break_wire(cause),
      })
      .finally(() => signal.removeEventListener('abort', failed));
    void turn.ending_reporter.catch((error) => this.log(error));
  }
  /** Nothing is written when this refuses. */
  private bound(): { client: AcpClient; config: AcpSessionConfiguration; sessionId: string } {
    if (this.stopped) throw new PromptWriteRefused('this child is being shut down');
    const sessionId = this.configuration?.session_id ?? null;
    if (!this.client || !this.configuration || sessionId === null)
      throw new PromptWriteRefused('this child has no bound session');
    return { client: this.client, config: this.configuration, sessionId };
  }
  private is_catalog_command(content: MessageContent): boolean {
    return (
      content.length === 1 &&
      content[0] instanceof MessageText &&
      this.events.available_commands !== null &&
      message_content_starts_with_command(
        content,
        new Set(this.events.available_commands.map((command) => command.name)),
      )
    );
  }
  private async automatic_compaction_content(content: MessageContent): Promise<MessageContent> {
    if (!isDeepStrictEqual(content, text_message_content(`/${COMPACT_COMMAND}`)))
      throw new PromptWriteRefused(
        'an automatic compaction write did not carry the canonical /compact request',
      );
    if (
      !(
        await observe_promise(
          this.events.first_commands.promise,
          AVAILABLE_COMMANDS_WAIT_TIMEOUT_SECONDS * 1000,
        )
      ).completed
    )
      throw new PromptWriteRefused(
        `this ${this.flavor.label} session did not advertise its commands`,
      );
    if (!this.events.available_commands?.some((command) => command.name === COMPACT_COMMAND))
      throw new PromptWriteRefused(
        `this ${this.flavor.label} session did not advertise the ${COMPACT_COMMAND} command`,
      );
    return content;
  }
  /**
   * A child whose process or wire ended cannot take a prompt, and none of this prompt reached it:
   * the core starts a fresh child for it.
   */
  private require_live_child(): void {
    const config = this.configuration;
    if (this.stopped || config === null || !config.wire_ended) return;
    const failure = config.wire_failure_text();
    throw new NeedsRebind(
      failure.why === null
        ? "this child's wire has already failed"
        : `this child's wire has already failed: ${failure.why}`,
      { failed_child_recovery: true, cause: failure.cause },
    );
  }
  async write_prompt(
    token: TurnToken,
    content: MessageContent,
    options: PromptOptions,
  ): Promise<BackendPromptAccepted> {
    this.require_live_child();
    const previous_prompt = this.last_prompt;
    if (previous_prompt && previous_prompt.timing.settled === undefined)
      throw new PromptWriteRefused('The previous prompt has no terminal reply.');
    if (previous_prompt?.confirmed) {
      if ((await previous_prompt.publication) === 'publication_failed')
        throw new PromptWriteRefused('The previous turn report failed.');
      this.require_live_child();
    }
    const native_command =
      (options.sender_message_count ?? 1) === 1 && this.is_catalog_command(options.sender_content);
    if (options.automatic_compaction)
      content = await this.automatic_compaction_content(options.sender_content);
    else if (native_command) content = options.sender_content;
    else {
      try {
        content = sender_labeled_composed_message_content(
          content,
          options.sender_content,
          options.sender_label,
        );
      } catch (error) {
        if (!(error instanceof ComposedMessageDoesNotContainSenderContent)) throw error;
        throw new PromptWriteRefused(error.message, { cause: error });
      }
    }
    // Composed before the selection changes, so a message that cannot be sent changes nothing.
    const prompt = await this.messages.prompt_blocks(content);
    const { config } = this.bound();
    if (this.flavor.use_agent_defaults && options.selection_change !== null)
      throw new PromptWriteRefused(
        'The installed agent uses its own model and reasoning defaults.',
      );
    const previous = [config.model, config.reasoning_effort] as const;
    try {
      if (options.selection_change !== null)
        await config.apply_values(
          options.selection_change.model,
          options.selection_change.reasoning_effort,
        );
    } catch (error) {
      // The prompt was not sent: the agent refused the selection first.
      if (!(error instanceof ConfigurationNotApplied)) throw error;
      this.require_live_child();
      // A model set before its effort was refused is put back, so the record stays true. One
      // that cannot be put back retires this child; the agent's refusal is still the answer.
      await config.restore(previous);
      throw new PromptWriteRefused(error.message, { cause: error });
    }
    await this.write_prompt_to_wire(token, prompt);
    return new BackendPromptAccepted({
      composed_content_delivered: !(options.automatic_compaction || native_command),
    });
  }
  private async write_prompt_to_wire(token: TurnToken, prompt: ContentBlock[]): Promise<void> {
    const { client, config, sessionId } = this.bound();
    this.require_live_child();
    if (this.events.turn !== null)
      throw new PromptWriteRefused('The previous turn is still active.');
    const outcome_watch = this.events.watch_outcome(sessionId);
    const writing = new Deferred<void>();
    let turn: AcpTurn | null = null;
    const timing: PromptReceipt['timing'] = {};
    if (this.last_prompt?.timing.cancelled !== undefined)
      this.trace_stop('next dispatch', this.last_prompt, performance.now());
    const request = client.begin_request<PromptResponse>(
      'session/prompt',
      { sessionId, prompt },
      {
        on_reply: () => {
          timing.reply = performance.now();
        },
        after_response: async () => {
          await writing.promise;
          // The reporter owns diagnostics. Its failure must not deadlock the wire or
          // produce the same diagnostic again through the response barrier.
          await turn?.ending_reporter?.catch(() => {});
        },
      },
    );
    try {
      await request.written;
      turn = this.events.begin(token, request, outcome_watch);
      turn.ending_reporter = this.events.report_ending(turn, {
        standard_error_tail: () => this.launcher.standard_error_tail(),
        wire_ended: () => config.wire_ended,
        break_wire: (cause) => config.break_wire(cause),
      });
      const receipt: PromptReceipt = {
        turn,
        timing,
        confirmed: false,
        publication: turn.ending_reporter
          .then(
            (): CancellationResult => 'published',
            (error): CancellationResult => {
              this.log(error);
              return 'publication_failed';
            },
          )
          .then((result) => {
            if (this.quarantined) return 'unconfirmed' as const;
            timing.published = performance.now();
            if (timing.cancelled !== undefined) this.trace_stop(result, receipt);
            return result;
          }),
      };
      this.last_prompt = receipt;
      void request.response.then(
        () => {
          timing.settled = performance.now();
          receipt.confirmed = true;
        },
        () => {
          timing.settled = performance.now();
        },
      );
    } catch (error) {
      config.break_wire(error);
      void request.response.catch((failure) => {
        if (!this.stopped) this.log(failure);
      });
      // A prompt refused before its write began did not reach the agent, so a fresh child can
      // take it, or a stopped one refuses it. One whose write began may be in a live agent's
      // input, and is not sent again.
      if (!request.write_started()) {
        this.require_live_child();
        throw new PromptWriteRefused(`the prompt was not written: ${acp_error_text(error)}`, {
          cause: error,
        });
      }
      throw new PromptWriteFailed(`the prompt did not reach the wire: ${acp_error_text(error)}`, {
        cause: error,
      });
    } finally {
      writing.resolve();
    }
  }
  /** ACP has no steer. The message waits and becomes the next prompt. */
  async steer(): Promise<BackendSteerOutcome> {
    return new BackendSteerRefused({
      refusal_reason: PromptDeliveryRefusalReason.backend_cannot_steer,
    });
  }
  private trace_stop(outcome: string, receipt: PromptReceipt, dispatch?: number): void {
    console.info('ACP Stop', { ...receipt.turn.token, ...receipt.timing, outcome, dispatch });
  }
  async cancel_running_turn(): Promise<void | CancellationResult | PendingCancellation> {
    const { client, config, sessionId } = this.bound();
    const turn = this.events.turn;
    const receipt = this.last_prompt;
    const limit = CANCELLED_TURN_ENDING_TIMEOUT_SECONDS * 1000;
    if (turn?.agent_outcome || !receipt) {
      config.require_wire();
      await config.guarded(() => client.notify('session/cancel', { sessionId }));
      turn?.agent_outcome?.resolve({ stopReason: 'cancelled' });
      if (turn?.ending_reporter && !(await observe_promise(turn.ending_reporter, limit)).completed)
        return {
          completion: turn.ending_reporter.then(
            () => 'published',
            () => 'publication_failed',
          ),
        };
      return 'published';
    }
    const stop = async (): Promise<CancellationResult> => {
      if (receipt.timing.settled === undefined) {
        try {
          await client.notify('session/cancel', { sessionId });
          receipt.timing.cancelled = performance.now();
        } catch {
          return 'unconfirmed';
        }
      }
      try {
        await receipt.turn.prompt;
      } catch {
        return 'unconfirmed';
      }
      return receipt.publication;
    };
    const result = await observe_promise(stop(), limit);
    if (receipt.confirmed) {
      if (result.completed && result.value !== 'unconfirmed') return result.value;
      this.trace_stop('publication pending', receipt);
      return { completion: receipt.publication };
    }
    this.quarantined = true;
    const cause = new Error('Stop did not receive a terminal prompt reply');
    config.break_wire(cause);
    this.trace_stop('unconfirmed', receipt);
    void this.events.abandon_current();
    client.close(cause);
    return 'unconfirmed';
  }
  async answer_permission_ask(ask_id: string, option_id: string): Promise<AnswerFate> {
    const turn = this.events.turn;
    const parked = turn?.parked_asks.get(ask_id);
    if (!turn || !parked || parked.answer.settled || parked.request_id === null)
      throw new PermissionAnswerWriteFailed(ask_id);
    if (!parked.options.some((option) => option.optionId === option_id)) return AnswerFate.refused;
    let client: AcpClient;
    try {
      const bound = this.bound();
      bound.config.require_wire();
      client = bound.client;
    } catch (error) {
      if (!(error instanceof PromptWriteFailed) && !(error instanceof PromptWriteRefused))
        throw error;
      throw new PermissionAnswerWriteFailed(`${ask_id}: ${error.message}`, { cause: error });
    }
    const reached_wire = client.response_written(parked.request_id);
    parked.answer.resolve({ outcome: { outcome: 'selected', optionId: option_id } });
    try {
      await reached_wire;
    } catch (error) {
      turn.parked_asks.delete(ask_id);
      throw new PermissionAnswerWriteFailed(`${ask_id}: ${acp_error_text(error)}`, {
        cause: error,
      });
    }
    this.events.answered(turn, ask_id, option_id);
    return AnswerFate.applied;
  }
  /** No ACP agent of this base raises a structured question, so there is none to answer. */
  async answer_user_input(request_id: string): Promise<AnswerFate> {
    throw new UserInputAnswerWriteFailed(request_id);
  }
  async withdraw_delivery(): Promise<boolean> {
    return true;
  }
  detach(options?: StopOptions): Promise<void> {
    return this.stop(options);
  }
  local_child_identity(): Promise<LocalChildIdentity | null> {
    return this.launcher.local_child_identity();
  }
  settled(): Promise<void> {
    return this.launcher.settled();
  }
  async stop(options?: StopOptions): Promise<void> {
    this.stopped = true;
    this.shutdown.abort(new Error('this child is being shut down'));
    const turn = this.events.turn;
    this.events.turn = null;
    if (turn) {
      this.events.abandon(turn);
      void turn.prompt.catch(() => {});
    }
    this.client?.close();
    await this.launcher.stop(options);
  }
  private log(error: unknown): void {
    console.warn(`conversation ${this.resolved_start.conversation_id}: ${acp_error_text(error)}`);
  }
}
export function create_acp_child_factory(
  flavor: AcpFlavor,
  dependencies: AcpChildDependencies,
): BackendChildFactory {
  return (options) => new AcpBackendChild(flavor, dependencies, options);
}
