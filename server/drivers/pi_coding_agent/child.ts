import { stat } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import {
  AgentMessageCompleted,
  AgentMessageDelta,
  BackendPromptAccepted,
  BackendSpawnFailed,
  BackendSteerRefused,
  BackendStreamEnded,
  ModelThinkingHappened,
  PermissionAnswerWriteFailed,
  PromptWriteFailed,
  PromptWriteRefused,
  SessionLoadFailed,
  ToolCallStarted,
  ToolCallFinished,
  TurnEnded,
  UserInputAnswerWriteFailed,
  VendorSessionCursorRebound,
  type BackendChild,
  type BackendChildFactory,
  type TurnToken,
  type CancellationResult,
  type PendingCancellation,
} from '../../conversation/backends/contracts.ts';
import { ensure_cli_compatible } from '../../conversation/backends/cli_compatibility.ts';
import {
  error_text,
  normalized_failure_summary,
} from '../../conversation/backends/failure_summary.ts';
import {
  PromptDeliveryRefusalReason,
  WorkspacePathPolicy,
  type ResolvedConversationStart,
} from '../../conversation/contracts.ts';
import {
  sender_labeled_composed_message_content,
  text_message_content,
  type MessageContent,
} from '../../conversation/message_content.ts';
import { CANCELLED_TURN_ENDING_TIMEOUT_SECONDS } from '../../conversation/runtime/configuration.ts';
import { WorkerScratch } from '../../conversation/worker_scratch.ts';
import { Deferred } from '../../core/deferred.ts';
import { observe_promise } from '../../core/promise_observer.ts';
import type { StopOptions } from '../../lifecycle/contracts.ts';
import { spawn_owned_process, type OwnedProcess } from '../../lifecycle/owned_processes.ts';
import { WorkerSupervisor } from '../../worker_supervision/index.ts';
import { scratch_owner, worker_ticket_id } from '../../worker_supervision/logic/worker_launch.ts';
import { RECORD_ROOT_ENV } from '../../worker_supervision/config.ts';
import { acp_child_environment } from '../acp/environment.ts';
import { AcpMessages } from '../acp/messages.ts';
import type { ExecutorDriverHost } from '../core/executor.ts';
import { pi_driver } from './driver.ts';
import { PiRpc, PiRefusal, type PiEvent } from './rpc.ts';

type Options = Parameters<BackendChildFactory>[0];
type Host = Omit<ExecutorDriverHost, 'home'>;
export function pi_environment(
  env: Host['environment'],
  role_materials: ResolvedConversationStart['role_materials'],
) {
  return acp_child_environment(
    env.PI_CODING_AGENT_DIR ? [['PI_CODING_AGENT_DIR', env.PI_CODING_AGENT_DIR]] : [],
    { role_materials },
    env,
  );
}

interface Turn {
  token: TurnToken;
  error?: string;
  publication: Deferred<CancellationResult>;
}

export class PiChild implements BackendChild {
  readonly stop_outside_lock = false;
  private readonly host: Host;
  private readonly options: Options;
  private readonly environment: Record<string, string>;
  private supervisor?: WorkerSupervisor;
  private scratch?: WorkerScratch;
  private owned?: OwnedProcess;
  private rpc?: PiRpc;
  private stopped = false;
  private reports = Promise.resolve();
  private turn?: Turn;
  // Stop can arrive after Pi settles but before the core commits the turn.
  private publication?: Promise<CancellationResult>;
  constructor(host: Host, options: Options, root?: string) {
    this.host = host;
    this.options = options;
    this.environment = pi_environment(host.environment, options.resolved_start.role_materials);
    this.environment.PLAN_SERVER_URL = host.panels_server_url;
    const records = root ?? host.environment[RECORD_ROOT_ENV];
    if (records) this.environment[RECORD_ROOT_ENV] = records;
  }

  async start(
    start: ResolvedConversationStart,
    { vendor_session_cursor: cursor }: { vendor_session_cursor: string | null },
  ) {
    if (start.workspace_path_policy === WorkspacePathPolicy.executor_default)
      throw new BackendSpawnFailed('executor workspace requires native resolution');
    const { workspace_folder: cwd, conversation_id } = start;
    const { executable, child_processes, worker_supervision, one_shot_children } = this.host;
    const sink = this.options.event_sink;
    const args = [executable, '--mode', 'rpc'];
    if (cursor !== null) {
      try {
        const { file } = JSON.parse(cursor);
        if (!isAbsolute(file) || !(await stat(file)).isFile())
          throw new Error('Invalid session file');
        args.push('--session', file);
      } catch (cause) {
        throw new SessionLoadFailed(
          'Pi cannot reopen its saved session. Check the session file on this machine.',
          { cause },
        );
      }
    }
    try {
      await ensure_cli_compatible(pi_driver.driver_kind, executable, {
        children: one_shot_children,
        environment: this.environment,
        working_directory: cwd,
      });
      const supervisor = await WorkerSupervisor.create(this.environment, cwd, {
        runtime: worker_supervision,
        conversation_id,
        worker_ticket_id: worker_ticket_id(start),
      });
      this.supervisor = supervisor;
      const owner = scratch_owner(start);
      if (owner !== null) {
        this.scratch = await WorkerScratch.create(supervisor.environment, {
          owner,
          processes: child_processes,
        });
        Object.assign(supervisor.environment, this.scratch.environment);
      }
      await sink.record_local_child_supervision?.(supervisor.path);
      if (this.stopped) throw new Error('Pi stopped before launch.');
      const owned = await spawn_owned_process(supervisor.argv(args), {
        working_directory: cwd,
        environment: supervisor.environment,
        child_processes,
        on_created: (child) => {
          this.owned = child;
        },
      });
      const pid = owned.child.pid;
      if (!pid) throw new Error('Pi did not start.');
      await supervisor.spawned(pid);
      await supervisor.started(pid);
      if (sink.record_local_child_custody) {
        const identity = await supervisor.identity();
        if (!identity) throw new Error('Cannot establish Pi process identity.');
        await sink.record_local_child_custody(identity);
      }
      this.rpc = new PiRpc(
        owned,
        (event) => this.enqueue(() => this.event(event)),
        (error) =>
          this.enqueue(async () => {
            if (this.turn)
              await this.finish(
                this.turn,
                new TurnEnded({
                  ending: 'failed',
                  error_summary: normalized_failure_summary(error.message),
                  child_disposition: 'broken',
                }),
              );
            else await sink.report(null, new BackendStreamEnded());
          }),
      );
      const state = await this.rpc.request('get_state');
      if (!state.sessionFile || !state.sessionId)
        throw new SessionLoadFailed('Pi did not provide a persistent session.');
      const actual = JSON.stringify({ file: resolve(cwd, state.sessionFile), id: state.sessionId });
      if (cursor !== null && actual !== cursor)
        throw new SessionLoadFailed('Pi did not reload the saved session.');
      await this.select(start.model);
      if (!cursor)
        await sink.report(null, new VendorSessionCursorRebound({ vendor_session_cursor: actual }));
    } catch (cause) {
      await this.stop();
      if (cause instanceof SessionLoadFailed) throw cause;
      throw new BackendSpawnFailed(
        'Pi could not start. ' + normalized_failure_summary(error_text(cause)),
        { cause },
      );
    }
  }

  private async select(model: string) {
    const split = model.indexOf('/');
    if (split < 1) throw new Error('Select a Pi model with its provider.');
    const provider = model.slice(0, split),
      modelId = model.slice(split + 1);
    const selected = await this.rpc!.request('set_model', { provider, modelId });
    if (selected.provider !== provider || selected.id !== modelId)
      throw new Error('Pi did not select ' + model);
  }

  async write_prompt(
    token: TurnToken,
    content: MessageContent,
    options: Parameters<BackendChild['write_prompt']>[2],
  ) {
    if (options.automatic_compaction)
      throw new PromptWriteRefused('Pi manages its own automatic compaction.');
    if (!this.rpc || this.stopped || this.turn) throw new PromptWriteRefused('Pi is not ready.');
    const messages = new AcpMessages(this.options.message_files, token.conversation_id);
    let blocks;
    try {
      blocks = await messages.prompt_blocks(
        sender_labeled_composed_message_content(
          content,
          options.sender_content,
          options.sender_label,
        ),
      );
      if (options.selection_change) await this.select(options.selection_change.model);
    } catch (cause) {
      throw new PromptWriteRefused(normalized_failure_summary(error_text(cause)), { cause });
    }
    const message = blocks
      .map((block) =>
        block.type === 'text'
          ? block.text
          : block.type === 'resource_link'
            ? '\n' + block.uri + '\n'
            : '',
      )
      .join('');
    const images = blocks.filter((block) => block.type === 'image');
    const turn: Turn = { token, publication: new Deferred() };
    this.turn = turn;
    this.publication = turn.publication.promise;
    try {
      const result = await this.rpc.request('prompt', { message, images });
      if (result.disposition === 'handled')
        this.enqueue(() => this.finish(turn, new TurnEnded({ ending: 'completed' })));
      return new BackendPromptAccepted({
        composed_content_delivered: true,
        agent_acceptance_proven: true,
      });
    } catch (cause) {
      this.turn = undefined;
      turn.publication.resolve('unconfirmed');
      const Failure = cause instanceof PiRefusal ? PromptWriteRefused : PromptWriteFailed;
      throw new Failure(normalized_failure_summary(error_text(cause)), { cause });
    }
  }

  // Read command responses independently while the core persists earlier events.
  private enqueue(report: () => Promise<void>) {
    this.reports = this.reports
      .then(async () => {
        if (!this.stopped) await report();
      })
      .catch((error) => {
        this.turn?.publication.resolve('publication_failed');
        console.error('Pi event report failed', normalized_failure_summary(error_text(error)));
      });
  }

  private async event(event: PiEvent) {
    const turn = this.turn;
    if (!turn) return;
    const sink = this.options.event_sink;
    switch (event.type) {
      case 'message_update': {
        const update = event.assistantMessageEvent;
        if (update.type === 'text_delta')
          await sink.report(turn.token, new AgentMessageDelta({ text_delta: update.delta }));
        if (update.type === 'thinking_delta')
          await sink.report(turn.token, new ModelThinkingHappened());
        break;
      }
      case 'message_end': {
        const message = event.message;
        if (message.role !== 'assistant') return;
        turn.error =
          message.stopReason === 'error'
            ? normalized_failure_summary(message.errorMessage)
            : undefined;
        const text = message.content
          .filter((block) => block.type === 'text')
          .map((block) => block.text)
          .join('');
        if (text)
          await sink.report(
            turn.token,
            new AgentMessageCompleted({ content: text_message_content(text) }),
          );
        break;
      }
      case 'tool_execution_start':
        await sink.report(
          turn.token,
          new ToolCallStarted({
            tool_call_id: event.toolCallId,
            title: event.toolName,
            tool_kind:
              event.toolName === 'bash'
                ? 'execute'
                : event.toolName === 'read'
                  ? 'read'
                  : ['edit', 'write'].includes(event.toolName)
                    ? 'edit'
                    : 'other',
          }),
        );
        break;
      case 'tool_execution_end':
        await sink.report(
          turn.token,
          new ToolCallFinished({
            tool_call_id: event.toolCallId,
            tool_call_status: event.isError ? 'failed' : 'completed',
          }),
        );
        break;
      case 'agent_settled':
        await this.finish(
          turn,
          new TurnEnded({
            ending: event.aborted ? 'interrupted' : turn.error ? 'failed' : 'completed',
            error_summary: event.aborted ? null : turn.error,
          }),
        );
    }
  }

  private async finish(turn: Turn, end: TurnEnded) {
    if (this.turn !== turn) return;
    this.turn = undefined;
    try {
      await this.options.event_sink.report(turn.token, end);
      turn.publication.resolve('published');
    } catch (error) {
      turn.publication.resolve('publication_failed');
      throw error;
    }
  }

  async cancel_running_turn(): Promise<CancellationResult | PendingCancellation> {
    const turn = this.turn;
    if (!turn) return this.publication ? { completion: this.publication } : 'unconfirmed';
    try {
      await this.rpc!.request('abort');
      const result = await observe_promise(
        turn.publication.promise,
        CANCELLED_TURN_ENDING_TIMEOUT_SECONDS * 1000,
      );
      if (result.completed) return result.value;
      if (this.turn !== turn) return { completion: turn.publication.promise };
      return 'unconfirmed';
    } catch {
      return 'unconfirmed';
    }
  }
  async steer() {
    return new BackendSteerRefused({
      refusal_reason: PromptDeliveryRefusalReason.backend_cannot_steer,
    });
  }
  async answer_permission_ask(id: string): Promise<never> {
    throw new PermissionAnswerWriteFailed(id);
  }
  async answer_user_input(id: string): Promise<never> {
    throw new UserInputAnswerWriteFailed(id);
  }
  async withdraw_delivery() {
    return true;
  }
  async local_child_identity() {
    return this.supervisor?.identity() ?? null;
  }
  detach(options?: StopOptions) {
    return this.stop(options);
  }
  async settled() {
    await this.supervisor?.shutdown_settled;
  }
  async stop(options?: StopOptions) {
    this.stopped = true;
    this.turn?.publication.resolve('unconfirmed');
    if (this.supervisor) {
      if (!this.owned?.child.pid) await this.supervisor.cancel_unspawned();
      const result = await this.supervisor.stop(async () => {
        await this.owned?.stop(options);
      }, options);
      if (!result.complete) throw new Error(result.reason);
    }
    await this.scratch?.close();
  }
}
