import { mkdir, readFile, writeFile, unlink, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import {
  AgentMessageCompleted,
  AgentMessageDelta,
  BackendPromptAccepted,
  BackendSpawnFailed,
  BackendSteerRefused,
  BackendStreamEnded,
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
import { letta_driver } from './driver.ts';
import {
  CONTROL_REQUEST_TIMEOUT_SECONDS,
  CHILD_OUTPUT_LINE_LIMIT_BYTES,
  STANDARD_ERROR_TAIL_MAXIMUM_CHARACTERS,
} from '../acp/configuration.ts';
import { is_record } from '../../core/records.ts';

type Options = Parameters<BackendChildFactory>[0];
type Host = Omit<ExecutorDriverHost, 'home'>;
export function letta_environment(
  env: Host['environment'],
  role_materials: ResolvedConversationStart['role_materials'],
) {
  return acp_child_environment(
    Object.entries(env).flatMap(([key, value]) =>
      value && ['LETTA_CONFIG_DIR', 'OLLAMA_BASE_URL', 'TMPDIR'].includes(key)
        ? [[key, value] as const]
        : [],
    ),
    { role_materials },
    env,
  );
}
const unresolved =
  'Letta Code did not confirm the previous turn ended. Messages remain held. Check local work before you start a new conversation.';
type Turn = { token: TurnToken; accepted: Deferred<void>; ended: boolean };
function cursor_for(start: ResolvedConversationStart, msg: Record<string, unknown>) {
  return JSON.stringify({
    panels: start.conversation_id,
    cwd: start.workspace_folder,
    agent_id: msg.agent_id,
    conversation_id: msg.conversation_id,
  });
}
function valid_ids(value: Record<string, unknown>) {
  return (
    typeof value.agent_id === 'string' &&
    /^agent-local-[a-z0-9-]+$/.test(value.agent_id) &&
    typeof value.conversation_id === 'string' &&
    /^local-conv-[a-z0-9-]+$/.test(value.conversation_id)
  );
}
export class LettaChild implements BackendChild {
  readonly stop_outside_lock = false;
  private readonly host: Host;
  private readonly options: Options;
  private readonly environment: Record<string, string>;
  private supervisor?: WorkerSupervisor;
  private scratch?: WorkerScratch;
  private owned?: OwnedProcess;
  private failed = false;
  private stopped = false;
  private interrupted = false;
  private turn?: Turn;
  private readonly ready = new Deferred<void>();
  private readonly marker: string;
  private readonly binding: string;
  private identity = '';
  private stderr = '';
  constructor(host: Host, options: Options, root?: string) {
    this.host = host;
    this.options = options;
    this.environment = letta_environment(host.environment, options.resolved_start.role_materials);
    this.environment.PLAN_SERVER_URL = host.panels_server_url;
    const home =
      this.environment.LETTA_CONFIG_DIR || join(this.environment.HOME ?? homedir(), '.letta');
    const key = createHash('sha256').update(options.resolved_start.conversation_id).digest('hex');
    this.marker = join(home, 'panels-unresolved', key);
    this.binding = join(home, 'panels-sessions', key);
    const records = root ?? host.environment[RECORD_ROOT_ENV];
    if (records) this.environment[RECORD_ROOT_ENV] = records;
  }

  async start(
    start: ResolvedConversationStart,
    { vendor_session_cursor: cursor, require_session_load }: Parameters<BackendChild['start']>[1],
  ) {
    if (start.workspace_path_policy === WorkspacePathPolicy.executor_default)
      throw new BackendSpawnFailed('executor workspace requires native resolution');
    const { workspace_folder: cwd, conversation_id } = start;
    const { executable, child_processes, worker_supervision, one_shot_children } = this.host;
    const sink = this.options.event_sink;

    if (!start.model.startsWith('ollama/'))
      throw new BackendSpawnFailed('Select a local Ollama model.');
    const args = [
      executable,
      '--backend',
      'local',
      '--model',
      start.model,
      '--permission-mode',
      // Dangerous mode: Letta Code's own full access. Otherwise Panels declines its asks.
      start.dangerous_mode ? 'unrestricted' : 'standard',
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--include-partial-messages',
    ];
    let binding: string | null;
    try {
      binding = await readFile(this.binding, 'utf8').catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (cursor === null && (require_session_load || binding !== null))
        throw new Error(
          'The saved Letta Code session is missing. Restore the original conversation before sending.',
        );
      if (binding !== null && binding !== cursor)
        throw new Error('The saved Letta Code session does not match this conversation.');
      await mkdir(dirname(this.marker), { recursive: true, mode: 0o700 });
      if (
        await stat(this.marker).catch((error) => {
          if (error.code !== 'ENOENT') throw error;
        })
      )
        throw new Error(unresolved);
      if (cursor === null) args.push('--new-agent');
      else {
        const saved = JSON.parse(cursor);
        if (saved.panels !== conversation_id || saved.cwd !== cwd || !valid_ids(saved))
          throw new Error('Invalid Letta Code session.');
        args.push('--conversation', saved.conversation_id);
      }
    } catch (cause) {
      throw new SessionLoadFailed(error_text(cause), { cause });
    }
    try {
      await ensure_cli_compatible(letta_driver.driver_kind, executable, {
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
      if (this.stopped) throw new Error('Letta Code stopped before launch.');
      const owned = await spawn_owned_process(supervisor.argv(args), {
        working_directory: cwd,
        environment: supervisor.environment,
        child_processes,
        on_created: (child) => {
          this.owned = child;
        },
      });
      const pid = owned.child.pid;
      if (!pid) throw new Error('Letta Code did not start.');
      await supervisor.spawned(pid);
      await supervisor.started(pid);
      if (sink.record_local_child_custody) {
        const identity = await supervisor.identity();
        if (!identity) throw new Error('Cannot establish Letta Code process identity.');
        await sink.record_local_child_custody(identity);
      }
      owned.child.stderr.setEncoding('utf8').on('data', (text: string) => {
        this.stderr = (this.stderr + text).slice(-STANDARD_ERROR_TAIL_MAXIMUM_CHARACTERS);
      });
      const failed = (error: Error) =>
        this.fail(error).catch((cause) =>
          console.error('Letta Code event report failed', error_text(cause)),
        );
      void owned.output_failed.then(failed);
      void this.read(owned, cursor).catch(failed);
      const init = await observe_promise(
        this.ready.promise,
        CONTROL_REQUEST_TIMEOUT_SECONDS * 1000,
      );
      if (!init.completed) throw new Error('Letta Code did not identify its conversation.');
      if (cursor === null)
        await sink.report(
          null,
          new VendorSessionCursorRebound({ vendor_session_cursor: this.identity }),
        );
      // Keep proof of a binding across successful turns. A failed launch must still allow a first send.
      if (binding === null) {
        await mkdir(dirname(this.binding), { recursive: true, mode: 0o700 });
        await writeFile(this.binding, this.identity, { flag: 'wx', mode: 0o600, flush: true });
      }
    } catch (cause) {
      await this.stop();
      const Failure = cursor === null ? BackendSpawnFailed : SessionLoadFailed;
      throw new Failure(
        'Letta Code could not open this conversation. ' +
          normalized_failure_summary(error_text(cause)),
        { cause },
      );
    }
  }
  private async read(owned: OwnedProcess, cursor: string | null) {
    let partial = '';
    for await (const chunk of owned.child.stdout.setEncoding('utf8')) {
      const lines = (partial + chunk).split('\n');
      partial = lines.pop()!;
      if (partial.length > CHILD_OUTPUT_LINE_LIMIT_BYTES)
        throw new Error('Letta Code record too large.');
      for (const line of lines) {
        if (this.stopped || this.interrupted || this.failed) return;
        if (!line.trim()) continue;
        const msg: unknown = JSON.parse(line);
        if (!is_record(msg)) throw new Error('Invalid Letta Code response.');
        await this.receive(msg, cursor);
      }
    }
    throw new Error('Letta Code closed. ' + this.stderr.trim());
  }
  private async receive(msg: Record<string, unknown>, cursor: string | null) {
    const start = this.options.resolved_start;
    if (!this.ready.settled) {
      if (
        msg.type !== 'system' ||
        msg.subtype !== 'init' ||
        !valid_ids(msg) ||
        msg.model !== start.model
      )
        throw new Error('Letta Code did not confirm the requested local model and session.');
      this.identity = cursor_for(start, msg);
      if (cursor !== null && cursor !== this.identity)
        throw new Error('Letta Code loaded a different agent or conversation.');
      this.ready.resolve();
      return;
    }
    if (msg.type === 'system' && msg.subtype === 'init')
      throw new Error('Letta Code changed sessions.');
    const turn = this.turn;
    if (!turn) return;
    const sink = this.options.event_sink;
    if (msg.type === 'queue_item_enqueued') {
      turn.accepted.resolve();
      return;
    }
    if (msg.type === 'control_request') {
      await this.send({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: msg.request_id,
          response: {
            behavior: 'deny',
            message: 'Panels declines interactive Letta Code tools.',
          },
        },
      });
      return;
    }
    if (
      msg.type === 'stream_event' &&
      is_record(msg.event) &&
      msg.event.message_type === 'assistant_message' &&
      Array.isArray(msg.event.content)
    ) {
      for (const block of msg.event.content)
        if (block.type === 'text' && typeof block.text === 'string')
          await sink.report(turn.token, new AgentMessageDelta({ text_delta: block.text }));
    }
    if (
      msg.type === 'message' &&
      msg.message_type === 'tool_call_message' &&
      is_record(msg.tool_call)
    ) {
      const call = msg.tool_call;
      await sink.report(
        turn.token,
        new ToolCallStarted({
          tool_call_id: String(call.tool_call_id),
          title: String(call.name),
          tool_kind: 'other',
        }),
      );
    }
    if (msg.type === 'message' && msg.message_type === 'tool_return_message')
      await sink.report(
        turn.token,
        new ToolCallFinished({
          tool_call_id: String(msg.tool_call_id),
          tool_call_status: msg.status === 'error' ? 'failed' : 'completed',
        }),
      );
    if (
      msg.type === 'stream_event' &&
      is_record(msg.event) &&
      msg.event.message_type === 'stop_reason'
    )
      turn.ended = msg.event.stop_reason === 'end_turn';
    if (msg.type === 'result') {
      if (!turn.ended || msg.subtype !== 'success' || cursor_for(start, msg) !== this.identity)
        throw new Error(unresolved);
      turn.accepted.resolve();
      if (typeof msg.result === 'string' && msg.result)
        await sink.report(
          turn.token,
          new AgentMessageCompleted({ content: text_message_content(msg.result) }),
        );
      if (this.interrupted || this.stopped) return;
      await unlink(this.marker);
      this.turn = undefined;
      await sink.report(turn.token, new TurnEnded({ ending: 'completed' }));
    }
  }
  private async fail(error: Error) {
    if (this.failed || this.interrupted || this.stopped) return;
    this.failed = true;
    this.ready.reject(error);
    const turn = this.turn;
    this.turn = undefined;
    if (turn && !turn.accepted.settled) {
      turn.accepted.reject(error);
      return;
    }
    const sink = this.options.event_sink;
    if (turn)
      await sink.report(
        turn.token,
        new TurnEnded({ ending: 'failed', error_summary: unresolved, child_disposition: 'broken' }),
      );
    else if (this.identity) await sink.report(null, new BackendStreamEnded());
  }
  private send(value: object) {
    return new Promise<void>((resolve, reject) =>
      this.owned!.child.stdin.write(JSON.stringify(value) + '\n', (error) =>
        error ? reject(error) : resolve(),
      ),
    );
  }
  async write_prompt(
    token: TurnToken,
    content: MessageContent,
    options: Parameters<BackendChild['write_prompt']>[2],
  ) {
    if (this.stopped || this.failed || this.interrupted || this.turn)
      throw new PromptWriteRefused('Letta Code is not ready.');
    if (options.automatic_compaction)
      throw new PromptWriteRefused('Letta Code manages compaction.');
    const messages = new AcpMessages(this.options.message_files, token.conversation_id);
    const blocks = await messages.prompt_blocks(
      sender_labeled_composed_message_content(
        content,
        options.sender_content,
        options.sender_label,
      ),
    );
    if (blocks.some((b) => b.type !== 'text' && b.type !== 'resource_link'))
      throw new PromptWriteRefused('Letta Code accepts text and file links only.');
    const text = blocks
      .map((b) =>
        b.type === 'text' ? b.text : b.type === 'resource_link' ? '\n' + b.uri + '\n' : '',
      )
      .join('');
    // Claim before the first byte. Only a matching successful result releases this conversation.
    try {
      await writeFile(this.marker, this.identity, { flag: 'wx', mode: 0o600, flush: true });
    } catch (cause) {
      throw new PromptWriteRefused(unresolved, { cause });
    }
    const turn = { token, accepted: new Deferred<void>(), ended: false };
    this.turn = turn;
    try {
      await this.send({ type: 'user', message: { role: 'user', content: text } });
      const result = await observe_promise(
        turn.accepted.promise,
        CONTROL_REQUEST_TIMEOUT_SECONDS * 1000,
      );
      if (!result.completed) throw new Error('No acceptance from Letta Code.');
      return new BackendPromptAccepted({
        composed_content_delivered: true,
        agent_acceptance_proven: true,
      });
    } catch (cause) {
      throw new PromptWriteFailed(unresolved, { cause });
    }
  }
  async cancel_running_turn(): Promise<CancellationResult> {
    // The CLI acknowledges interrupt before the provider stops. Leave the marker in place.
    this.interrupted = true;
    if (this.owned)
      void this.send({
        type: 'control_request',
        request_id: 'stop',
        request: { subtype: 'interrupt' },
      }).catch(() => {});
    return 'unconfirmed';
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
    this.turn?.accepted.reject(new Error('Letta Code stopped.'));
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
