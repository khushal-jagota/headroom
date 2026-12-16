import { mkdir, readFile, writeFile, unlink, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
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
import { sdk_entry } from './installation.ts';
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

import {
  CONTROL_REQUEST_TIMEOUT_SECONDS,
  CHILD_OUTPUT_LINE_LIMIT_BYTES,
  STANDARD_ERROR_TAIL_MAXIMUM_CHARACTERS,
} from '../acp/configuration.ts';
import { is_record } from '../../core/records.ts';

type Options = Parameters<BackendChildFactory>[0];
type Host = Omit<ExecutorDriverHost, 'home'>;
export function mastracode_environment(
  env: Host['environment'],
  role_materials: ResolvedConversationStart['role_materials'],
) {
  return acp_child_environment(
    Object.entries(env).flatMap(([key, value]) =>
      value && ['MASTRA_APP_DATA_DIR', 'TMPDIR'].includes(key) ? [[key, value] as const] : [],
    ),
    { role_materials },
    env,
  );
}
const unresolved =
  'MastraCode did not confirm the previous turn ended. Messages remain held. Check local work before you start a new conversation.';
type Turn = { token: TurnToken; accepted: Deferred<void> };
export const bridge = fileURLToPath(new URL('./session.ts', import.meta.url));
export class MastraChild implements BackendChild {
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
    this.environment = mastracode_environment(
      host.environment,
      options.resolved_start.role_materials,
    );
    this.environment.PLAN_SERVER_URL = host.panels_server_url;
    const home =
      this.environment.MASTRA_APP_DATA_DIR ||
      join(this.environment.HOME ?? homedir(), '.local', 'share', 'mastracode');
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
    const { executable, child_processes, worker_supervision } = this.host;
    const sink = this.options.event_sink;

    const resource = createHash('sha256')
      .update(JSON.stringify([conversation_id, cwd]))
      .digest('hex');
    let thread: string | undefined;
    let binding: string | null;
    try {
      binding = await readFile(this.binding, 'utf8').catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (cursor === null && (require_session_load || binding !== null))
        throw new Error(
          'The saved MastraCode session is missing. Restore the original conversation before sending.',
        );
      if (binding !== null && binding !== cursor)
        throw new Error('The saved MastraCode session does not match this conversation.');
      await mkdir(dirname(this.marker), { recursive: true, mode: 0o700 });
      if (
        await stat(this.marker).catch((error) => {
          if (error.code !== 'ENOENT') throw error;
        })
      )
        throw new Error(unresolved);
      if (cursor !== null) {
        const saved = JSON.parse(cursor);
        if (saved.resource !== resource || typeof saved.thread !== 'string' || !saved.thread.trim())
          throw new Error('Invalid MastraCode thread or workspace.');
        thread = saved.thread;
      }
    } catch (cause) {
      throw new SessionLoadFailed(error_text(cause), { cause });
    }
    try {
      const args = [
        process.execPath,
        bridge,
        await sdk_entry(executable),
        resource,
        start.model,
        thread ?? '',
        start.dangerous_mode ? 'dangerous_mode' : 'approval_required',
      ];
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
      if (this.stopped) throw new Error('MastraCode stopped before launch.');
      const owned = await spawn_owned_process(supervisor.argv(args), {
        working_directory: cwd,
        environment: supervisor.environment,
        child_processes,
        on_created: (child) => {
          this.owned = child;
        },
      });
      const pid = owned.child.pid;
      if (!pid) throw new Error('MastraCode did not start.');
      await supervisor.spawned(pid);
      await supervisor.started(pid);
      if (sink.record_local_child_custody) {
        const identity = await supervisor.identity();
        if (!identity) throw new Error('Cannot establish MastraCode process identity.');
        await sink.record_local_child_custody(identity);
      }
      owned.child.stderr.setEncoding('utf8').on('data', (text: string) => {
        this.stderr = (this.stderr + text).slice(-STANDARD_ERROR_TAIL_MAXIMUM_CHARACTERS);
      });
      const failed = (error: Error) =>
        this.fail(error).catch((cause) =>
          console.error('MastraCode event report failed', error_text(cause)),
        );
      void owned.output_failed.then(failed);
      void this.read(owned, cursor).catch(failed);
      const init = await observe_promise(
        this.ready.promise,
        CONTROL_REQUEST_TIMEOUT_SECONDS * 1000,
      );
      if (!init.completed) throw new Error('MastraCode did not identify its conversation.');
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
        'MastraCode could not open this conversation. ' +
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
        throw new Error('MastraCode record too large.');
      for (const line of lines) {
        if (this.stopped || this.interrupted || this.failed) return;
        if (!line.trim()) continue;
        const msg: unknown = JSON.parse(line);
        if (!is_record(msg)) throw new Error('Invalid MastraCode response.');
        await this.receive(msg, cursor);
      }
    }
    throw new Error('MastraCode closed. ' + this.stderr.trim());
  }
  private async receive(msg: Record<string, unknown>, cursor: string | null) {
    if (msg.type === 'error') throw new Error(String(msg.message));
    if (!this.ready.settled) {
      if (
        msg.type !== 'ready' ||
        typeof msg.thread !== 'string' ||
        !msg.thread ||
        msg.model !== this.options.resolved_start.model
      )
        throw new Error('MastraCode did not confirm the requested model and thread.');
      this.identity = JSON.stringify({ resource: msg.resource, thread: msg.thread });
      if (cursor !== null && cursor !== this.identity)
        throw new Error('MastraCode loaded a different thread.');
      this.ready.resolve();
      return;
    }
    const turn = this.turn;
    if (!turn) return;
    const sink = this.options.event_sink;
    if (msg.type === 'agent_start') turn.accepted.resolve();
    if (msg.type === 'delta' && typeof msg.text === 'string')
      await sink.report(turn.token, new AgentMessageDelta({ text_delta: msg.text }));
    if (msg.type === 'tool_start')
      await sink.report(
        turn.token,
        new ToolCallStarted({
          tool_call_id: String(msg.id),
          title: String(msg.name),
          tool_kind: 'other',
        }),
      );
    if (msg.type === 'tool_end')
      await sink.report(
        turn.token,
        new ToolCallFinished({
          tool_call_id: String(msg.id),
          tool_call_status: msg.failed ? 'failed' : 'completed',
        }),
      );
    if (msg.type === 'result') {
      if (!turn.accepted.settled || msg.thread !== JSON.parse(this.identity).thread)
        throw new Error(unresolved);
      if (typeof msg.text === 'string' && msg.text)
        await sink.report(
          turn.token,
          new AgentMessageCompleted({ content: text_message_content(msg.text) }),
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
        new TurnEnded({
          ending: 'failed',
          error_summary: normalized_failure_summary(error.message) + ' ' + unresolved,
          child_disposition: 'broken',
        }),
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
      throw new PromptWriteRefused('MastraCode is not ready.');
    if (options.automatic_compaction)
      throw new PromptWriteRefused('MastraCode manages compaction.');
    const messages = new AcpMessages(this.options.message_files, token.conversation_id);
    const blocks = await messages.prompt_blocks(
      sender_labeled_composed_message_content(
        content,
        options.sender_content,
        options.sender_label,
      ),
    );
    if (blocks.some((b) => b.type !== 'text' && b.type !== 'resource_link'))
      throw new PromptWriteRefused('MastraCode accepts text and file links only.');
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
    const turn = { token, accepted: new Deferred<void>() };
    this.turn = turn;
    try {
      await this.send({ text });
      const result = await observe_promise(
        turn.accepted.promise,
        CONTROL_REQUEST_TIMEOUT_SECONDS * 1000,
      );
      if (!result.completed) throw new Error('No acceptance from MastraCode.');
      return new BackendPromptAccepted({
        composed_content_delivered: true,
        agent_acceptance_proven: true,
      });
    } catch (cause) {
      throw new PromptWriteFailed(
        normalized_failure_summary(error_text(cause)) + ' ' + unresolved,
        { cause },
      );
    }
  }
  async cancel_running_turn(): Promise<CancellationResult> {
    // A disconnected provider can continue work after the local session exits.
    this.interrupted = true;
    if (this.owned) void this.send({ stop: true }).catch(() => {});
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
    this.turn?.accepted.reject(new Error('MastraCode stopped.'));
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
