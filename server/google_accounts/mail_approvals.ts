/**
 * A proposed mail is a card in the proposing agent's own conversation. The owner approves or
 * declines it, the home sends it, and the agent hears the outcome as an ordinary message.
 * The card's events are its only record: each change appends the card's new snapshot.
 */
import { randomUUID } from 'node:crypto';
import type { Principal, RequestContext } from '../core/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import type { Database, ReadSql } from '../core/database/contracts.ts';
import type { SqliteProcessConversationSystem } from '../conversation/system.ts';
import type { ConversationHttpWriteScope } from '../conversation/http/writes.ts';
import { PromptDeliveryMode, PromptDeliveryRefused } from '../conversation/contracts.ts';
import { MailApprovalEventPayload } from '../conversation/events.ts';
import { text_message_content } from '../conversation/message_content.ts';
import { mailApprovalSnapshot } from '../conversation/record/codec.ts';
import { origin_conversation } from '../credentials/requests/actions.ts';
import { manager_lifecycle_lock } from '../managers/service.ts';
import { sender_conversation_link_key } from '../message_delivery/service.ts';
import { conversation_link_lock } from '../runtime/conversation_start.ts';
import type { MailApprovalRowBody } from '../../web/src/lib/conversation/view/contracts.ts';
import { connected_addresses } from './accounts.ts';
import type { OutgoingMail } from './logic/mail.ts';
import { outgoing_mail } from './logic/mail.ts';

export interface MailApprovalRuntime {
  readonly database: Database;
  readonly core: SqliteProcessConversationSystem;
  readonly writes: ConversationHttpWriteScope;
  /** Sends a mail now and returns Gmail's message id. */
  send_mail(mail: OutgoingMail): Promise<string>;
}

interface StoredApproval {
  conversation_id: string;
  approval: MailApprovalRowBody;
}

export function latest_approval(sql: ReadSql, approval_id: string): StoredApproval {
  const row = sql.get<{ conversation_id: string; payload: string }>(
    `SELECT conversation_id,payload FROM conversation_events
     WHERE kind='mail_approval' AND json_extract(payload,'$.approval.approval_id')=?
     ORDER BY sequence DESC LIMIT 1`,
    [approval_id],
  );
  if (row === undefined) throw new PlannerError('not_found', 'mail approval not found');
  return {
    conversation_id: row.conversation_id,
    approval: mailApprovalSnapshot(JSON.parse(row.payload).approval),
  };
}

function outcome_prompt(approval: MailApprovalRowBody): string {
  const what =
    approval.state === 'sent'
      ? `The owner approved it and the home sent it. Gmail message id: ${approval.detail}.`
      : approval.state === 'declined'
        ? 'The owner declined it. It was not sent.'
        : approval.state === 'failed'
          ? `The owner approved it, but Google refused the send, so it was not sent: ${approval.detail}.`
          : 'The owner approved it, but the send did not finish with a clear answer. It may or may not have gone out. Do not send it again without checking the Sent folder.';
  return `Mail approval result for "${approval.subject}" to ${approval.to.join(', ')} (approval ${approval.approval_id}): ${what}`;
}

export class MailApprovalOperations {
  readonly #runtime: MailApprovalRuntime;

  constructor(runtime: MailApprovalRuntime) {
    this.#runtime = runtime;
  }

  /** Admitted work runs to its end even when the browser leaves, as credential requests do. */
  async #shield<T>(operation: () => Promise<T>): Promise<T> {
    return await this.#runtime.writes.run(() =>
      Promise.resolve().then(() =>
        this.#runtime.core.workspace_admission.operation(async (admitted) => {
          if (!admitted) throw new Error('Workspace admission is closed for an owner update.');
          return await operation();
        }),
      ),
    );
  }

  #append(conversation_id: string, approval: MailApprovalRowBody): Promise<MailApprovalRowBody> {
    return this.#runtime.core.record_events_transaction(conversation_id, () => ({
      value: approval,
      payloads: [new MailApprovalEventPayload({ approval })],
    }));
  }

  /** An agent proposes a mail. The recipient rule applies here and again at the send. */
  propose(ctx: RequestContext, raw: unknown): Promise<MailApprovalRowBody> {
    const principal = ctx.principal;
    if (!['chief', 'manager', 'ticket'].includes(principal.kind))
      throw new PlannerError('agent_forbidden', 'only an agent proposes a mail for approval');
    let origin: string;
    try {
      origin = this.#runtime.database.read((sql) => origin_conversation(sql, ctx));
    } catch (error) {
      if (!(error instanceof PlannerError)) throw error;
      throw new PlannerError(
        'agent_forbidden',
        'a mail proposal needs the current conversation of the proposing agent',
      );
    }
    const value = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    if (typeof value.reason !== 'string' || !value.reason.trim())
      throw new PlannerError('validation', 'say in reason why the mail should go');
    const reason = value.reason.trim().slice(0, 2000);
    const mail = outgoing_mail(raw, this.#runtime.database.read(connected_addresses));
    const approval: MailApprovalRowBody = {
      kind: 'mail_approval',
      approval_id: randomUUID(),
      title: `Mail for approval: ${mail.subject || '(no subject)'}`,
      ...mail,
      reason,
      requester: { kind: principal.kind as 'chief' | 'manager' | 'ticket', id: principal.id },
      state: 'pending',
      detail: null,
    };
    return this.#shield(() => this.#append(origin, approval));
  }

  decide(approval_id: string, approve: boolean): Promise<MailApprovalRowBody> {
    const { core } = this.#runtime;
    return this.#shield(async () => {
      const { conversation_id } = this.#runtime.database.read((sql) =>
        latest_approval(sql, approval_id),
      );
      // The state check and the next snapshot share one record transaction, so two clicks
      // cannot both start a send.
      const taken = await core.record_events_transaction(conversation_id, (tx) => {
        const current = latest_approval(tx, approval_id).approval;
        if (current.state !== 'pending')
          throw new PlannerError('stale_claim', `this mail is already ${current.state}`);
        const next: MailApprovalRowBody = {
          ...current,
          state: approve ? 'sending' : 'declined',
        };
        return { value: next, payloads: [new MailApprovalEventPayload({ approval: next })] };
      });
      let result = taken;
      if (approve) {
        let state: MailApprovalRowBody['state'];
        let detail: string;
        try {
          const connected = this.#runtime.database.read(connected_addresses);
          detail = await this.#runtime.send_mail(outgoing_mail(taken, connected));
          state = 'sent';
        } catch (error) {
          // A refusal from Google or from the recipient rule proves nothing was sent. Anything
          // else, such as a timeout or a Google server error, leaves the outcome unknown.
          const refused =
            error instanceof PlannerError &&
            ((error.code === 'google_refused' && Number(error.detail.status) < 500) ||
              error.code === 'google_sign_in_needed' ||
              error.code === 'recipient_not_allowed' ||
              error.code === 'validation' ||
              error.code === 'not_found');
          state = refused ? 'failed' : 'uncertain';
          detail = error instanceof Error ? error.message : String(error);
        }
        result = await this.#append(conversation_id, { ...taken, state, detail });
      }
      await this.#deliver(conversation_id, result);
      return result;
    });
  }

  /** Tell the proposing agent, in the same conversation that proposed the mail. */
  async #deliver(origin: string, approval: MailApprovalRowBody): Promise<void> {
    const { core } = this.#runtime;
    const principal: Principal = approval.requester;
    const deliver = async (): Promise<void> => {
      let link_key: string;
      try {
        link_key = sender_conversation_link_key(this.#runtime.database, principal);
      } catch (error) {
        if (error instanceof PlannerError) return;
        throw error;
      }
      await conversation_link_lock(link_key).run(async () => {
        try {
          this.#runtime.database.read((sql) =>
            origin_conversation(sql, { principal, conversationId: origin } as RequestContext),
          );
        } catch (error) {
          // A retired conversation never receives the outcome in its replacement.
          if (error instanceof PlannerError) return;
          throw error;
        }
        try {
          const fate = await core.send(origin, text_message_content(outcome_prompt(approval)), {
            sender_label: 'Panels mail approval result',
            sender_message_id: `mail-approval:${approval.approval_id}:${approval.state}`,
            mode: PromptDeliveryMode.steer,
            record_refusal: true,
          });
          if (fate instanceof PromptDeliveryRefused)
            console.error('mail approval result refused', origin, fate.refusal_reason);
        } catch (error) {
          console.error('mail approval result delivery failed', origin, error);
        }
      });
    };
    if (principal.kind === 'manager') await manager_lifecycle_lock(principal.id).run(deliver);
    else await deliver();
  }
}
