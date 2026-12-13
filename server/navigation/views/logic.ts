import { createHash } from 'node:crypto';
import type {
  NavigationRecord,
  ViewContentReference,
  ViewRecord,
} from '../../../web/src/lib/navigation/contracts.ts';
import type { Fact, Key } from './contracts.ts';
import type { TicketNeed } from '../../tickets/contracts.ts';
import { compact } from '../logic/json.ts';
import {
  TICKET_GROUPS,
  decide_ticket_presentation,
  ticket_actions,
  ticketIsTerminal,
  type TicketGroup,
  type TicketPresentation as SharedTicketPresentation,
} from '../../tickets/logic/status_presentation.ts';
import { VIEW_CONFIG } from './configuration.ts';
export const GROUPS = TICKET_GROUPS;
export function sectionKey(
  section: string,
  owner: Key | null,
  group = 'all',
  childFilter = 'all',
): string {
  return compact([section, owner, group, childFilter]);
}
/**
 * A record as the view sends it. Pending asks travel only on `GET /api/review/queue`, so
 * navigation views never spend their record budget on them. The change digest keeps them so a
 * changed ask still updates the navigation projection.
 */
export function project(
  record: NavigationRecord,
  settledOnly = false,
  withPendingAsk = false,
): ViewRecord {
  const value: Fact = { ...record.value };
  const { kind, id } = record;
  if (settledOnly && kind === 'manager' && value.settled) {
    return {
      kind,
      id,
      value: Object.fromEntries(
        ['title', 'created_at', 'updated_at', 'settled', 'conversation_id'].map((name) => [
          name,
          value[name],
        ]),
      ),
    } as ViewRecord;
  }
  if (kind === 'conversation') {
    return {
      kind,
      id,
      value: Object.fromEntries(
        [
          'owner_read_through_sequence',
          'first_unread_owner_message_at',
          'latest_ask_at',
          'latest_owner_message_sequence',
          ...(withPendingAsk ? ['pending_ask', 'pending_ask_identity'] : []),
          'error_acknowledged_through_sequence',
          'attention',
        ].map((name) => [name, value[name]]),
      ),
    } as ViewRecord;
  }
  if (kind === 'ticket' || kind === 'manager') {
    Object.assign(value, projectRecap(kind, id, value));
  }
  return { kind, id, value } as ViewRecord;
}
/** Inline recap or preview + content reference when a recap exceeds the inline budget. */
export function projectRecap(
  kind: 'ticket' | 'manager',
  id: string,
  value: Fact,
): { recap: string; recap_reference: ViewContentReference | null } {
  const recap = String(value.recap ?? '');
  const size = Buffer.byteLength(recap);
  if (size > VIEW_CONFIG.inline_recap_bytes) {
    return {
      recap: String(value.recap_preview ?? ''),
      recap_reference: {
        owner: { kind, id },
        version: createHash('sha256').update(recap).digest('hex'),
        utf8_bytes: size,
      },
    };
  }
  return { recap, recap_reference: null };
}
/** The server's decision about a Ticket, with the one word for what it needs next. */
export type TicketPresentation = SharedTicketPresentation & {
  needs: TicketNeed;
  awaiting_reply: boolean;
  awaiting_answer: boolean;
};
export { ticketIsTerminal };
const NEED_BY_GROUP: Record<TicketGroup, TicketNeed> = {
  awaiting_approval: 'owner_approval',
  awaiting_answer: 'owner_answer',
  assigned: 'owner_stage',
  awaiting_reply: 'owner_reply',
  status_awaiting_approval: 'agent_approval',
  agent: 'working',
  empty: 'ready',
  blocked: 'blocked',
  errored: 'errored',
  backlog: 'backlog',
  done: 'done',
};
/**
 * The one word for what a Ticket needs next. Unlike a list group, it names an unread message.
 * Backlog and done win over every waiting word, so a caller may pass null for those Tickets.
 */
export function ticket_need(value: Fact, attention: Fact | null): TicketNeed {
  return ticket_presentation(value, attention).needs;
}
export function ticket_presentation(
  value: Fact,
  attention: Fact | null,
  parentSettled = false,
): TicketPresentation {
  const { need, ...presentation } = decide_ticket_presentation(value, attention, parentSettled);
  return { ...presentation, needs: NEED_BY_GROUP[need] };
}
export function eligibleForOwnerReview(value: Fact): boolean {
  return (
    ticket_actions(value, false).awaiting_approval &&
    value.gating_field != null &&
    value.proposal_field != null &&
    value.proposal_created_at != null
  );
}
export function reviewPartIsLive(
  kind: string,
  owner: Fact,
  parentSettled = false,
  part: 'message' | 'request' = 'message',
): boolean {
  if (kind === 'ticket') {
    const actions = ticket_actions(owner, parentSettled);
    return part === 'message' ? actions.review_messages : actions.review_requests;
  }
  return kind !== 'manager' || !owner.settled;
}
