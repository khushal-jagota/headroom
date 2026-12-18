import { answer_at_acceptance } from '../message_delivery/acceptance.ts';
/** Bind canonical agent mutations and native message dispatch to one inbox position. */
import { apply } from '../tickets/core/apply.ts';
import { lookup } from '../tickets/core/decide.ts';
import { IncomingMessage } from 'node:http';
import { addAbortListener } from 'node:events';
import { ADMITTED_REQUEST_SCOPE } from '../core/http/lifetime.ts';
import type { FastifyInstance, InjectOptions } from 'fastify';
import type { Clock } from '../core/clock.ts';
import type { Principal, RequestContext } from '../core/contracts.ts';
import { IN_PROCESS_REQUEST_CONTEXT } from '../core/authority/identity.ts';
import { failure_payload, is_failure_response } from '../cli/http.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { admitCommand, unidentifiedCommandRefusal } from '../core/authority/intake.ts';
import type { ExecutorIdentity } from '../execution_identity.ts';
import type {
  ConversationSystem,
  NativeMessageOperation,
  PromptDeliveryMode,
} from '../conversation/contracts.ts';
import { scoped_message_attachments } from '../message_delivery/message_attachments.ts';
import { HttpError } from '../core/http/errors.ts';
import { send_message } from '../message_delivery/service.ts';
import { current_manager_id } from '../managers/id_replacements.ts';
import { ConversationStartAborted } from '../runtime/abort.ts';
import {
  read_agent_message,
  replay_agent_message,
  retain_published_message_files,
  write_agent_message_receipt,
} from '../message_delivery/data/agent_acceptances.ts';
import {
  principal as message_principal,
  message_text,
  message_delivery_mode,
  result_json,
} from '../message_delivery/routes.ts';
import { acceptance_wait_fields } from '../message_delivery/status.ts';
import { ENTRIES } from '../membership/collections.ts';
import {
  write_create_ticket,
  write_patch_ticket,
  ticket_created_event,
} from '../tickets/routes.ts';
import { read_ticket } from '../tickets/data/index.ts';
import { proposal_filed_event } from '../tickets/logic/proposal_events.ts';
import type { ConversationEventPayload } from '../conversation/events.ts';
import { ticket_json } from '../tickets/views.ts';
import { current_agent_owner } from './data/child_custody.ts';
import { InboxStore } from './data/inbox.ts';
import type { PublishedFiles } from './data/inbox.ts';
import type { InboxRuns, PublishFiles } from './home_inbox.ts';
import type { WireValue } from './contracts.ts';
import type { JsonValue } from './wire.generated.ts';
import { require_current_incarnation_in_transaction } from './home_presence_store.ts';
import { decode_value, ExecutorValidationError } from './protocol.ts';
import { now_ms } from './clock.ts';
import { is_record as is_json_object } from './../core/records.ts';

type Json = WireValue<'JsonObject'>;
/** Any agent write without a transactional operation. The home runs its ordinary route. */
export const CLI_REQUEST = 'cli.request';
const RELAYED_WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
// Leave time to settle the send and save its refusal within the inbox's 20-second observation window.
const CHIEF_MESSAGE_ADMISSION_LIMIT_MS = 15_000;
/**
 * Saved before the route runs. It stays when the home stops, or the route runs out of time,
 * before the route answers.
 */
const UNFINISHED_REQUEST: Json = {
  error: {
    code: 'uncertain',
    message:
      'Home did not confirm that this request finished, so its effect is unknown. Check the current state before you repeat it.',
    detail: {},
  },
};
interface AgentRequest {
  readonly method: string;
  readonly url: string;
  readonly body: Json | null;
}
/** A local generic agent has no launch identity, so its relayed requests have none either. */
export function agent_request_context(
  principal: { readonly kind: string; readonly id: string },
  conversation_id: string,
): RequestContext {
  return principal.kind === 'conversation'
    ? { principal: { kind: 'unidentified', id: 'unidentified' }, conversationId: null }
    : { principal: principal as Principal, conversationId: conversation_id };
}
/** Inside the write: the child still acts for the principal that its request was judged as. */
function require_same_agent_owner(
  sql: ReadSql,
  child: WireValue<'ChildReference'>,
  principal: Principal,
): void {
  const current = agent_request_context(current_agent_owner(sql, child), '').principal;
  if (current.kind !== principal.kind || current.id !== principal.id)
    throw new PlannerError('agent_forbidden', 'child assignment changed');
}
/** Run one route in this process as the agent. Ordinary route authority decides. */
export function inject_agent_request(
  app: FastifyInstance,
  context: RequestContext,
  request: AgentRequest,
  signal?: AbortSignal,
) {
  return app.inject({
    method: request.method as InjectOptions['method'],
    url: request.url,
    signal,
    ...(request.body === null
      ? {}
      : { payload: JSON.stringify(request.body), headers: { 'content-type': 'application/json' } }),
    Request: class extends IncomingMessage {
      get [ADMITTED_REQUEST_SCOPE]() {
        return app.request_lifetime;
      }
      get [IN_PROCESS_REQUEST_CONTEXT]() {
        return context;
      }
    },
  });
}
/** A JSON answer is data. A file is text whatever it holds, as `send_text` reads it locally. */
function json_answer(headers: Record<string, unknown>): boolean {
  const media = String(headers['content-type'] ?? '')
    .split(';')[0]!
    .trim()
    .toLowerCase();
  return (
    headers['content-disposition'] === undefined &&
    (media === 'application/json' || /^application\/.+\+json$/.test(media))
  );
}
/** The JSON that the agent's CLI receives, the same as it decodes from the local route. */
export function agent_response_json(
  status: number,
  body: string,
  headers: Record<string, unknown>,
): Json {
  let data: unknown = null;
  let parsed = true;
  try {
    data = JSON.parse(body);
  } catch {
    parsed = false;
  }
  const refused = is_failure_response(data);
  if (status < 200 || status >= 300 || refused) {
    const payload = failure_payload(status, data, body) as Json;
    // A receipt and an IPC error carry an error object, never bare text.
    return is_json_object(payload.error)
      ? payload
      : (failure_payload(status, { detail: data }, body) as Json);
  }
  if (!parsed || !json_answer(headers)) return { text: body };
  return is_json_object(data) ? (data as Json) : { data: data as JsonValue };
}
function agent_request(args: Json): AgentRequest {
  const { method, path, body } = args;
  if (typeof method !== 'string' || !RELAYED_WRITE_METHODS.has(method))
    throw new PlannerError('validation', 'an agent request needs a write method');
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//'))
    throw new PlannerError('validation', 'an agent request path must be a server path');
  if (body !== null && !is_json_object(body))
    throw new PlannerError('validation', 'an agent request body must be a JSON object or null');
  const target = new URL(path, 'http://executor');
  return { method, url: target.pathname + target.search, body };
}
/** Effects use the caller's writer. Canonical domain writers own all mutation rules. */
export function write_ticket_mutation(
  tx: TransactionSql,
  write: WireValue<'CliWrite'>,
  principal: Principal,
  clock: Clock,
): Json {
  const args = write.arguments;
  if (!is_json_object(args.body))
    throw new PlannerError('validation', 'ticket mutation needs a body');
  const body = { ...args.body };
  for (const key of ['manager', 'ceiling_holder']) {
    const target = body[key];
    if (is_json_object(target) && target.kind === 'manager' && typeof target.id === 'string')
      body[key] = { ...target, id: current_manager_id(tx, target.id) };
  }
  let route = '/api/tickets/{ticket_id}',
    method = 'PATCH';
  let params: Record<string, string> = { ticket_id: args.ticket_id as string };
  if (write.operation === 'ticket.create') {
    route = '/api/tickets';
    method = 'POST';
    params = {};
  } else if (write.operation === 'ticket.propose') {
    route += '/propose';
    method = 'POST';
  } else if (write.operation === 'ticket.send_back') {
    route += '/reject';
    method = 'POST';
  } else if (write.operation === 'ticket.block' || write.operation === 'ticket.unblock') {
    route = '/api/collections/{collection}/{container_id}/{member_id}';
    method = write.operation === 'ticket.block' ? 'PUT' : 'DELETE';
    params = {
      collection: 'blockers',
      container_id: args.ticket_id as string,
      member_id: args.blocker_id as string,
    };
  }
  admitCommand(tx, principal, method, route, params, body);
  if (write.operation === 'ticket.block' || write.operation === 'ticket.unblock') {
    const ticket_id = args.ticket_id,
      blocker_id = args.blocker_id;
    if (typeof ticket_id !== 'string' || typeof blocker_id !== 'string')
      throw new PlannerError('validation', 'blocker IDs must be text');
    ENTRIES.blockers[write.operation === 'ticket.block' ? 'add' : 'remove']({
      tx,
      principal,
      container_id: ticket_id,
      member_id: blocker_id,
      now: clock.nowUnix(),
    });
    return { collection: 'blockers', container_id: ticket_id, member_id: blocker_id, ok: true };
  }
  if (write.operation === 'ticket.create')
    return write_create_ticket(tx, body, principal, clock.nowUnix()) as Json;
  const ticket_id = args.ticket_id;
  if (typeof ticket_id !== 'string')
    throw new PlannerError('validation', 'ticket mutation needs ticket_id');
  if (write.operation === 'ticket.propose') {
    if (typeof body.body !== 'string')
      throw new PlannerError('validation', 'proposal body must be text');
    if (body.expected_stage != null && typeof body.expected_stage !== 'string')
      throw new PlannerError('validation', 'expected_stage must be text');
    const { ticket, filed_stage } = apply(tx, 'propose', ticket_id, {
      body: body.body,
      principal,
      now: clock.nowUnix(),
      expected_stage: body.expected_stage as string | null | undefined,
    });
    return { ...ticket_json(ticket, clock.nowUnix()), filed_stage } as Json;
  }
  if (write.operation === 'ticket.edit')
    return write_patch_ticket(tx, ticket_id, body, principal, clock.nowUnix()) as Json;
  if (write.operation === 'ticket.send_back')
    return send_back_from_earlier_machine_code(tx, ticket_id, body, principal, clock.nowUnix());
  throw new PlannerError('validation', 'unsupported transactional executor mutation');
}
/**
 * Machine code from before `decide` sends a send back as its own operation, with the proposal
 * revision it read. It runs as decide, and answers with the Ticket as before.
 */
function send_back_from_earlier_machine_code(
  tx: TransactionSql,
  ticket_id: string,
  body: Record<string, unknown>,
  principal: Principal,
  now: number,
): Json {
  const ticket = read_ticket(tx, ticket_id);
  const proposal_id = body.expected_proposal_revision;
  if (proposal_id === undefined || proposal_id === null)
    throw new PlannerError('validation', 'a decision note requires expected_proposal_revision');
  const operation_id =
    typeof body.decision_id === 'string'
      ? body.decision_id
      : `machine:${ticket_id}:${String(proposal_id)}:send_back`;
  // A retry after the send back finds its saved receipt. Nothing is parked by then.
  if (lookup(tx, ticket_id, operation_id, principal).receipt?.outcome === 'applied')
    return ticket_json(read_ticket(tx, ticket_id), now) as Json;
  const { receipt } = apply(
    tx,
    'decide',
    ticket_id,
    operation_id,
    {
      decision: 'send_back',
      field: ticket.pending_proposal?.field ?? '',
      proposal_id,
      message: body.message ?? null,
    },
    principal,
    now,
  );
  if (receipt?.error)
    throw new PlannerError(receipt.error.code, receipt.error.message, receipt.error.detail);
  return ticket_json(read_ticket(tx, ticket_id), now) as Json;
}
export class AgentWrites {
  readonly store: InboxStore;
  readonly clock: Clock;
  readonly runs: InboxRuns;
  conversations!: ConversationSystem;
  app!: FastifyInstance;
  constructor(store: InboxStore, clock: Clock, runs: InboxRuns) {
    this.store = store;
    this.clock = clock;
    this.runs = runs;
  }
  async accept(
    envelope: WireValue<'QueuedEnvelope'>,
    identity: ExecutorIdentity,
    publish: PublishFiles,
  ): Promise<WireValue<'AcceptanceReceipt'>> {
    const write = decode_value(envelope.payload, 'CliWrite');
    if (write.child.conversation_id !== envelope.conversation_id)
      throw new ExecutorValidationError('CLI conversation conflicts with envelope');
    // A generic conversation acts as a local generic agent does: without a Panels identity.
    await this.runs.authority(write.child);
    const context = agent_request_context(
      this.store.database.read((sql) => current_agent_owner(sql, write.child)),
      write.child.conversation_id,
    );
    const principal = context.principal;
    if (write.operation === 'message.attach')
      throw new PlannerError(
        'validation',
        'Update the sending machine to send message attachments.',
      );
    if (write.operation === CLI_REQUEST)
      return this.relay_request(envelope, write, context, identity, await publish());
    // Its ordinary routes refuse such a write at the HTTP door. These operations refuse it here.
    if (principal.kind === 'unidentified') {
      const refusal = unidentifiedCommandRefusal(
        write.operation === 'message.send' ? write.arguments.body : null,
      );
      if (refusal !== null) throw refusal;
    }
    const published = await publish();
    if (write.operation === 'message.send')
      return this.deliver_message(envelope, write, principal, identity, published);
    const mutate = (tx: TransactionSql) => {
      require_same_agent_owner(tx, write.child, principal);
      return write_ticket_mutation(tx, write, principal, this.clock);
    };
    const options = { identity, published };
    const chat = context.conversationId;
    // The chat keeps a row for a Ticket it created and a proposal it filed.
    const kept = (tx: TransactionSql, result: Json): ConversationEventPayload => {
      if (write.operation === 'ticket.create') return ticket_created_event(result);
      return proposal_filed_event(
        read_ticket(tx, result.id as string),
        result.filed_stage as string,
      );
    };
    const receipt =
      (write.operation === 'ticket.create' || write.operation === 'ticket.propose') &&
      chat !== null &&
      this.conversations.record_events_transaction
        ? await this.conversations.record_events_transaction(chat, (tx) => {
            // A replayed submission is not fresh, so the chat records it once.
            const [receipt, fresh] = this.store.accept_in_transaction(
              tx,
              envelope,
              mutate,
              now_ms(),
              options,
            );
            return {
              value: receipt,
              payloads: fresh ? [kept(tx, receipt.result as Json)] : [],
            };
          })
        : this.store.accept(envelope, mutate, now_ms(), options);
    return receipt;
  }
  private async deliver_message(
    envelope: WireValue<'QueuedEnvelope'>,
    write: WireValue<'CliWrite'>,
    principal: Principal,
    identity: ExecutorIdentity,
    published: PublishedFiles | null,
  ): Promise<WireValue<'AcceptanceReceipt'>> {
    const input = write.arguments.body;
    if (!is_json_object(input))
      throw new PlannerError('validation', 'message body must be an object');
    const target = message_principal(input.target);
    const recipient =
      target.kind === 'manager'
        ? { ...target, id: this.store.database.read((sql) => current_manager_id(sql, target.id)) }
        : target;
    const body: Record<string, unknown> = { ...input, target: recipient };
    if ('files' in body && (!Array.isArray(body.files) || body.files.length))
      throw new PlannerError(
        'validation',
        'Update the sending machine to send message attachments.',
      );
    if (recipient.kind === 'owner') {
      if ('attachment_upload_ids' in body)
        throw new PlannerError('validation', 'Files require an agent recipient.');
      return this.accept_owner_message(envelope, write, principal, identity, published);
    }
    const previous = this.store.preflight(envelope, { identity });
    if (previous !== null) return previous;
    const message = message_text(body.message);
    const mode = Object.hasOwn(body, 'mode')
      ? message_delivery_mode(body.mode)
      : message_delivery_mode();
    this.store.database.read((sql) => {
      require_same_agent_owner(sql, write.child, principal);
      admitCommand(sql, principal, 'POST', '/api/messages/send', {}, body);
    });
    const context = { principal, conversationId: envelope.conversation_id };
    const admission = scoped_message_attachments(
      this.store.database,
      this.store.staging.db_path,
      context,
      recipient,
      message,
      envelope.submission_id,
      body.attachment_upload_ids,
    );
    const files = await retain_published_message_files(published);
    const message_record = {
      submission_id: envelope.submission_id,
      machine_id: this.store.machine_id,
      sender_id: envelope.sender_id,
      source_conversation_id: envelope.conversation_id,
      source: principal,
      envelope,
      recipient,
      mode,
      message,
    };
    let receipt: WireValue<'AcceptanceReceipt'> | null = null;
    const chief_admission = recipient.kind === 'chief' ? new AbortController() : null;
    const timeout =
      chief_admission === null
        ? undefined
        : addAbortListener(AbortSignal.timeout(CHIEF_MESSAGE_ADMISSION_LIMIT_MS), () => {
            if (receipt === null) chief_admission.abort(new ConversationStartAborted());
          });
    try {
      return await answer_at_acceptance(
        (recording_receipt) =>
          send_message(
            this.conversations,
            this.store.database,
            this.clock,
            context,
            recipient,
            admission?.content.bind(admission) ?? message,
            mode,
            {
              sender_message_id: envelope.submission_id,
              recording_receipt,
              admission,
              chief_admission_signal: chief_admission?.signal,
            },
          ),
        {
          sender_id: envelope.sender_id,
          submission_id: envelope.submission_id,
          in_admission: (tx, conversation_id, queue_reason) => {
            // The core can still finish a raw operation after its observer is canceled.
            // Check before custody and its receipt commit in the same transaction.
            chief_admission?.signal.throwIfAborted();
            require_current_incarnation_in_transaction(
              tx,
              identity.executor_incarnation,
              this.store.machine_id,
            );
            require_same_agent_owner(tx, write.child, principal);
            const prior = this.store.prior_receipt(tx, envelope, identity);
            if (prior !== null)
              throw new PlannerError('retry_later', 'Message position changed before acceptance');
            admitCommand(tx, principal, 'POST', '/api/messages/send', {}, body);
            this.store.require_file_owner(tx, envelope);
            this.store.require_unchanged_files(envelope, published);
            admission?.pin_message_files(tx, conversation_id);
            const accepted: WireValue<'AcceptanceReceipt'> = {
              sender_id: envelope.sender_id,
              submission_id: envelope.submission_id,
              disposition: 'accepted',
              accepted_at_vps_ms: now_ms(),
              result: {
                target: { kind: recipient.kind, id: recipient.id },
                conversation_id,
                fate: 'accepted',
                submission_id: envelope.submission_id,
                ...acceptance_wait_fields(tx, conversation_id, queue_reason),
              },
            };
            write_agent_message_receipt(
              tx,
              {
                ...message_record,
                target_conversation_id: conversation_id,
                receipt: accepted,
                pending: true,
              },
              files,
              tx.get<{ delivery_order: number }>(
                'SELECT delivery_order FROM recipient_deliveries WHERE submission_id=?',
                [`${conversation_id}:${envelope.submission_id}`],
              )!.delivery_order,
            );
            this.store.write_position(tx, envelope, accepted);
            receipt = accepted;
          },
          accepted: () => {
            if (receipt === null) throw new Error('recipient admission omitted its receipt');
            return receipt;
          },
          before_acceptance: () => {
            throw new Error('recipient completed without durable custody');
          },
          failure_label: 'accepted recipient delivery failed',
        },
      );
    } catch (error) {
      if (error instanceof HttpError) throw new PlannerError('validation', error.message);
      if (!(error instanceof ConversationStartAborted && chief_admission?.signal.aborted))
        throw error;
      return this.store.database.write((tx) => {
        require_same_agent_owner(tx, write.child, principal);
        const prior = this.store.prior_receipt(tx, envelope, identity);
        if (prior !== null) return prior;
        const refusal: WireValue<'AcceptanceReceipt'> = {
          sender_id: envelope.sender_id,
          submission_id: envelope.submission_id,
          disposition: 'refused',
          accepted_at_vps_ms: now_ms(),
          result: {
            error: {
              code: 'message_admission_timed_out',
              message:
                'Home did not accept the message to Chief before the deadline. Send it again.',
              detail: {},
            },
          },
        };
        write_agent_message_receipt(
          tx,
          {
            ...message_record,
            target_conversation_id: null,
            receipt: refusal,
            pending: false,
          },
          [],
        );
        this.store.write_position(tx, envelope, refusal);
        return refusal;
      });
    } finally {
      timeout?.[Symbol.dispose]();
    }
  }

  private async accept_owner_message(
    envelope: WireValue<'QueuedEnvelope'>,
    write: WireValue<'CliWrite'>,
    principal: Principal,
    identity: ExecutorIdentity,
    published: PublishedFiles | null,
  ): Promise<WireValue<'AcceptanceReceipt'>> {
    const previous = this.store.preflight(envelope, { identity });
    if (previous !== null) return previous;
    const body = write.arguments.body;
    if (!is_json_object(body))
      throw new PlannerError('validation', 'message body must be an object');
    const recipient = message_principal(body.target);
    const message = message_text(body.message);
    const mode = Object.hasOwn(body, 'mode')
      ? message_delivery_mode(body.mode)
      : message_delivery_mode();
    const files = await retain_published_message_files(published);
    const operation: NativeMessageOperation = {
      sender_id: envelope.sender_id,
      submission_id: envelope.submission_id,
      in_commit: (tx, conversation_id) => {
        require_current_incarnation_in_transaction(
          tx,
          identity.executor_incarnation,
          this.store.machine_id,
        );
        require_same_agent_owner(tx, write.child, principal);
        if (conversation_id !== envelope.conversation_id)
          throw new PlannerError(
            'agent_forbidden',
            'sender conversation changed before message acceptance',
          );
        const replay = replay_agent_message(tx, envelope, this.store.machine_id, principal);
        if (replay !== null) return;
        if (this.store.prior_receipt(tx, envelope, identity) !== null)
          throw new PlannerError('retry_later', 'Message position changed before acceptance');
        admitCommand(tx, principal, 'POST', '/api/messages/send', {}, body);
        this.store.require_file_owner(tx, envelope);
        this.store.require_unchanged_files(envelope, published);
        const receipt: WireValue<'AcceptanceReceipt'> = {
          sender_id: envelope.sender_id,
          submission_id: envelope.submission_id,
          disposition: 'accepted',
          accepted_at_vps_ms: now_ms(),
          result: {
            target: { kind: recipient.kind, id: recipient.id },
            conversation_id,
            fate: 'recorded',
          },
        };
        write_agent_message_receipt(
          tx,
          {
            submission_id: envelope.submission_id,
            machine_id: this.store.machine_id,
            sender_id: envelope.sender_id,
            source_conversation_id: envelope.conversation_id,
            source: principal,
            envelope,
            recipient,
            mode,
            message,
            target_conversation_id: conversation_id,
            receipt,
            pending: false,
          },
          files,
        );
        this.store.write_position(tx, envelope, receipt);
      },
    };
    await send_message(
      this.conversations,
      this.store.database,
      this.clock,
      { principal, conversationId: envelope.conversation_id },
      recipient,
      message,
      mode,
      { sender_message_id: envelope.submission_id, recording_receipt: operation },
    );
    const accepted = this.store.database.read((sql) =>
      read_agent_message(sql, envelope.submission_id),
    );
    if (accepted === null) throw new Error('owner message completed without durable custody');
    return accepted.receipt;
  }
  /**
   * Exactly one route run per inbox position. The admitted route and receipt remain owned
   * together through graceful shutdown, even after its HTTP caller disconnects.
   * A process crash during an arbitrary external effect still leaves an uncertain receipt.
   */
  private async relay_request(
    envelope: WireValue<'QueuedEnvelope'>,
    write: WireValue<'CliWrite'>,
    context: RequestContext,
    identity: ExecutorIdentity,
    published: PublishedFiles | null,
  ): Promise<WireValue<'AcceptanceReceipt'>> {
    const reserved = this.store.database.write((tx) => {
      require_current_incarnation_in_transaction(
        tx,
        identity.executor_incarnation,
        this.store.machine_id,
      );
      const previous = this.store.prior_receipt(tx, envelope, identity);
      if (previous !== null) return { previous, request: null };
      const request = agent_request(write.arguments);
      require_same_agent_owner(tx, write.child, context.principal);
      this.store.require_file_owner(tx, envelope);
      this.store.require_unchanged_files(envelope, published);
      const unfinished: WireValue<'AcceptanceReceipt'> = {
        sender_id: envelope.sender_id,
        submission_id: envelope.submission_id,
        disposition: 'uncertain',
        accepted_at_vps_ms: now_ms(),
        result: UNFINISHED_REQUEST,
      };
      this.store.write_position(tx, envelope, unfinished, { dispatching: true });
      return { previous: unfinished, request };
    });
    if (reserved.request === null) return reserved.previous;
    // accept_items retains this complete operation, and endpoint shutdown joins it before
    // the database closes. An HTTP observation timeout must not discard the final receipt.
    const response = await inject_agent_request(this.app, context, reserved.request);
    const result = agent_response_json(response.statusCode, response.body, response.headers);
    const disposition = is_failure_response(result) ? 'refused' : 'accepted';
    return this.store.database.write((tx) =>
      this.finish_dispatch(tx, envelope, result, disposition),
    );
  }
  private finish_dispatch(
    tx: TransactionSql,
    envelope: WireValue<'QueuedEnvelope'>,
    result: Json,
    disposition: WireValue<'AcceptanceReceipt'>['disposition'],
  ): WireValue<'AcceptanceReceipt'> {
    const previous = tx.get<{ result_json: string; submission_id: string; disposition: string }>(
      'SELECT * FROM machine_inbox_positions WHERE sender_id=? AND conversation_id=?',
      [envelope.sender_id, envelope.conversation_id],
    );
    if (!previous || previous.submission_id !== envelope.submission_id)
      throw new ExecutorValidationError('message inbox position changed during dispatch');
    if (previous.disposition !== 'dispatching') return InboxStore.receipt(previous);
    const receipt: WireValue<'AcceptanceReceipt'> = {
      sender_id: envelope.sender_id,
      submission_id: envelope.submission_id,
      disposition,
      result,
      accepted_at_vps_ms: now_ms(),
    };
    this.store.write_position(tx, envelope, receipt);
    return receipt;
  }
}
/** A message's receipt follows its delivery fate. */
function delivery_disposition(result: Json): WireValue<'AcceptanceReceipt'>['disposition'] {
  if (Object.hasOwn(result, 'error')) return 'refused';
  return result.fate === 'uncertain' ? 'uncertain' : 'accepted';
}
