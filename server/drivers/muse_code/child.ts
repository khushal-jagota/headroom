import { realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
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
import { Connection, MspError } from '@muse-code/sdk';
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
import { connect, control } from './protocol.ts';
type Options = Parameters<BackendChildFactory>[0];
type Host = Omit<ExecutorDriverHost, 'home'>;
export function muse_environment(
  env: Host['environment'],
  role_materials: ResolvedConversationStart['role_materials'],
) {
  const configRoot = env.PLAN_MUSE_CONFIG_ROOT || env.XDG_CONFIG_HOME;
  const environment = acp_child_environment(
    [
      ['MUSE_NO_AUTO_UPDATE', '1'],
      ...[
        'XDG_DATA_HOME',
        'XDG_STATE_HOME',
        'XDG_CACHE_HOME',
        'MUSE_AUTH_PATH',
        RECORD_ROOT_ENV,
      ].flatMap((name) => (env[name] ? [[name, env[name]] as const] : [])),
    ],
    { role_materials },
    env,
  );
  if (configRoot) environment.XDG_CONFIG_HOME = configRoot;
  return environment;
}

interface Admission {
  id: string;
  queued: boolean;
}

interface Turn {
  token: TurnToken;
  admission: Deferred<Admission | null>;
  messages: Set<string>;
  publication: Deferred<CancellationResult>;
}

export class MuseChild implements BackendChild {
  readonly stop_outside_lock = false;
  private readonly host: Host;
  private readonly options: Options;
  private readonly environment: Record<string, string>;
  private supervisor?: WorkerSupervisor;
  private scratch?: WorkerScratch;
  private owned?: OwnedProcess;
  private rpc?: Connection;
  private sessionId = '';
  private stopped = false;
  private reports = Promise.resolve();
  private turn?: Turn;
  // Stop can arrive after Muse settles but before the core commits the turn.
  private publication?: Promise<CancellationResult>;
  constructor(host: Host, options: Options, root?: string) {
    this.host = host;
    this.options = options;
    this.environment = muse_environment(host.environment, options.resolved_start.role_materials);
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
    const { executable, child_processes, worker_supervision } = this.host;
    const sink = this.options.event_sink;
    const args = [executable, 'serve'];
    try {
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
      if (this.stopped) throw new Error('Muse stopped before launch.');
      const owned = await spawn_owned_process(supervisor.argv(args), {
        working_directory: cwd,
        environment: supervisor.environment,
        child_processes,
        on_created: (child) => {
          this.owned = child;
        },
      });
      const pid = owned.child.pid;
      if (!pid) throw new Error('Muse did not start.');
      await supervisor.spawned(pid);
      await supervisor.started(pid);
      if (sink.record_local_child_custody) {
        const identity = await supervisor.identity();
        if (!identity) throw new Error('Cannot establish Muse process identity.');
        await sink.record_local_child_custody(identity);
      }
      const rpc = (this.rpc = await connect(owned));
      this.listen(rpc);
      const sessionId = (this.sessionId = cursor ?? rpc.mintCommandId());
      const modelId = start.model;
      try {
        let session;
        if (cursor === null) {
          session = (
            await control(rpc.command('session/start', { sessionId, workspaceRoot: cwd, modelId }))
          ).session;
        } else {
          const resumed = await control(
            rpc.command('session/resume', { sessionId, excludeItems: true }),
          );
          if (
            resumed.history.noneReason === 'projectionUnavailable' ||
            resumed.pendingRequests.length
          )
            throw new Error('Muse session is unavailable or needs an interactive decision.');
          session = resumed.session;
        }
        if (session.sessionId !== sessionId || session.activeTurnId)
          throw new Error('Muse did not open the requested idle session.');
        const root = session.workspaceRoot;
        if (!root || !isAbsolute(root) || (await realpath(root)) !== (await realpath(cwd)))
          throw new Error('Muse did not verify the conversation workspace.');
        if (session.modelId !== modelId) await this.select(modelId);
      } catch (cause) {
        if (cursor !== null)
          throw new SessionLoadFailed(
            'Muse cannot resume this session. ' + normalized_failure_summary(error_text(cause)),
            { cause },
          );
        throw cause;
      }
      if (cursor === null)
        await sink.report(
          null,
          new VendorSessionCursorRebound({ vendor_session_cursor: sessionId }),
        );
    } catch (cause) {
      await this.stop();
      if (cause instanceof SessionLoadFailed) throw cause;
      throw new BackendSpawnFailed(
        'Muse could not start. ' + normalized_failure_summary(error_text(cause)),
        { cause },
      );
    }
  }

  private async select(model: string) {
    const reply = await control(
      this.rpc!.command('session/setModel', {
        sessionId: this.sessionId,
        model: { modelId: model },
      }),
    );
    if (reply.status !== 'accepted') throw new Error('Muse did not accept model ' + model);
  }

  async write_prompt(
    token: TurnToken,
    content: MessageContent,
    options: Parameters<BackendChild['write_prompt']>[2],
  ) {
    if (options.automatic_compaction)
      throw new PromptWriteRefused('Muse manages its own automatic compaction.');
    if (!this.rpc || this.stopped || this.turn) throw new PromptWriteRefused('Muse is not ready.');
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
    const input = blocks.map((block) =>
      block.type === 'image'
        ? { type: 'image' as const, base64Data: block.data, mediaType: block.mimeType }
        : {
            type: 'text' as const,
            text:
              block.type === 'text' ? block.text : block.type === 'resource_link' ? block.uri : '',
          },
    );
    const turn: Turn = {
      admission: new Deferred(),
      token,
      publication: new Deferred(),
      messages: new Set(),
    };
    this.turn = turn;
    this.publication = turn.publication.promise;
    try {
      const result = await control(
        this.rpc.command<'turn/start'>(
          'turn/start',
          { sessionId: this.sessionId, input },
          { maxAttempts: 1 },
        ),
      );
      if (result.status !== 'accepted' || !result.turnId)
        throw new Error('Muse did not acknowledge the requested turn.');
      turn.admission.resolve({ id: result.turnId, queued: result.disposition === 'queued' });
      return new BackendPromptAccepted({
        composed_content_delivered: true,
        agent_acceptance_proven: true,
      });
    } catch (cause) {
      this.turn = undefined;
      turn.admission.resolve(null);
      turn.publication.resolve('unconfirmed');
      const Failure = cause instanceof MspError ? PromptWriteRefused : PromptWriteFailed;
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
        console.error('Muse event report failed', normalized_failure_summary(error_text(error)));
      });
  }

  private listen(rpc: Connection) {
    const sink = this.options.event_sink;
    void rpc.closed.then(() =>
      this.enqueue(async () => {
        if (this.turn)
          await this.finish(
            this.turn,
            new TurnEnded({
              ending: 'failed',
              error_summary: 'Muse Code disconnected.',
              child_disposition: 'broken',
            }),
          );
        else await sink.report(null, new BackendStreamEnded());
      }),
    );
    // Notifications can precede the acknowledgement. Keep their wire order while the
    // SDK reads the reply independently. Only its turn ID identifies the accepted input.
    const onTurn = (
      sessionId: string,
      turnId: string | null,
      apply: (turn: Turn, admission: Admission) => Promise<void> | void,
    ) => {
      const turn = this.turn;
      if (!turn || sessionId !== this.sessionId) return;
      this.enqueue(async () => {
        const admission = await turn.admission.promise;
        if (this.turn !== turn || !admission || (turnId !== null && turnId !== admission.id))
          return;
        await apply(turn, admission);
      });
    };
    const refuse = ({ sessionId, turnId }: { sessionId?: unknown; turnId?: unknown }) => {
      if (typeof sessionId !== 'string' || typeof turnId !== 'string') return;
      onTurn(sessionId, turnId, (turn) =>
        this.finish(
          turn,
          new TurnEnded({
            ending: 'failed',
            child_disposition: 'broken',
            error_summary:
              'Muse requires an interactive decision. Panels cannot answer approval or input requests.',
          }),
        ),
      );
    };
    rpc.addNotificationListener('approval/requested', refuse);
    rpc.addNotificationListener('userInput/requested', refuse);
    rpc.onServerRequest(async (request) => {
      refuse(request.params ?? {});
      return {};
    });
    rpc.addNotificationListener('turn/started', ({ sessionId, turnId }) => {
      onTurn(sessionId, turnId, (_, admission) => {
        admission.queued = false;
      });
    });
    rpc.addNotificationListener('turn/unqueued', ({ sessionId, turnId }) => {
      onTurn(sessionId, turnId, (turn) =>
        this.finish(turn, new TurnEnded({ ending: 'interrupted' })),
      );
    });
    rpc.addNotificationListener('item/started', ({ sessionId, item }) => {
      if (!item.turnId) return;
      onTurn(sessionId, item.turnId, async (turn) => {
        if (item.kind === 'agentMessage') turn.messages.add(item.itemId);
        if (item.kind === 'reasoning') await sink.report(turn.token, new ModelThinkingHappened());
        if (item.kind === 'toolCall')
          await sink.report(
            turn.token,
            new ToolCallStarted({
              tool_call_id: item.itemId,
              title: item.tool ?? 'Muse tool',
              tool_kind: 'other',
            }),
          );
      });
    });
    rpc.addNotificationListener('item/delta', ({ sessionId, itemId, field, delta }) => {
      // Deltas only name the item. Its start must belong to this turn.
      onTurn(sessionId, null, async (turn) => {
        if (turn.messages.has(itemId) && (!field || field === 'text'))
          await sink.report(turn.token, new AgentMessageDelta({ text_delta: delta }));
      });
    });
    rpc.addNotificationListener('item/completed', ({ sessionId, item }) => {
      if (!item.turnId) return;
      onTurn(sessionId, item.turnId, async (turn) => {
        turn.messages.delete(item.itemId);
        if (item.kind === 'agentMessage' && item.text)
          await sink.report(
            turn.token,
            new AgentMessageCompleted({ content: text_message_content(item.text) }),
          );
        if (item.kind === 'toolCall')
          await sink.report(
            turn.token,
            new ToolCallFinished({
              tool_call_id: item.itemId,
              tool_call_status: item.status === 'completed' ? 'completed' : 'failed',
            }),
          );
      });
    });
    rpc.addNotificationListener(
      'turn/completed',
      ({ sessionId, turnId, terminal, error, reason }) => {
        onTurn(sessionId, turnId, (turn) => {
          const ending =
            terminal === 'completed'
              ? 'completed'
              : terminal === 'cancelled'
                ? 'interrupted'
                : 'failed';
          const summary =
            error?.kind === 'authRequired'
              ? 'Run muse login on the machine that runs Muse Code.'
              : error?.requestDenied
                ? 'Muse denied this request. Check model access.'
                : normalized_failure_summary(error?.message ?? reason ?? 'Muse turn failed.');
          return this.finish(
            turn,
            new TurnEnded({ ending, error_summary: ending === 'failed' ? summary : null }),
          );
        });
      },
    );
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
      const admission = await turn.admission.promise;
      if (!admission) return 'unconfirmed';
      if (this.turn !== turn) return { completion: turn.publication.promise };
      const target = { sessionId: this.sessionId, turnId: admission.id };
      if (admission.queued) {
        try {
          await control(this.rpc!.command('turn/unqueue', target));
        } catch (error) {
          // A queued turn can start before Muse receives the reclaim.
          if (!(error instanceof MspError) || this.turn !== turn) throw error;
          await control(this.rpc!.command('turn/interrupt', target));
        }
      } else await control(this.rpc!.command('turn/interrupt', target));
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
    this.turn?.admission.resolve(null);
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
