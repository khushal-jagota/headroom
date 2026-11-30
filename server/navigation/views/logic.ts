import { createHash } from 'node:crypto';
import type { NavigationRecord, ViewRecord } from '../../../web/src/lib/navigation/contracts.ts';
import type { Fact, Key } from './contracts.ts';
import type { TicketNeed } from '../../tickets/contracts.ts';
import { compact } from '../logic/json.ts';
import {
  TICKET_GROUPS,
  decide_ticket_presentation,
  ticket_group,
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
 * A record as the view sends it. `withPendingAsk` is false outside the review window: only a
 * Review card answers the waiting ask, so other windows do not spend their budget on it. The
 * change digest keeps it, so a changed ask still reaches the review window.
 */
export function project(
  record: NavigationRecord,
  settledOnly = false,
  withPendingAsk = true,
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
          ...(withPendingAsk ? ['pending_ask'] : []),
          'error_acknowledged_through_sequence',
          'attention',
        ].map((name) => [name, value[name]]),
      ),
    } as ViewRecord;
  }
  if (kind === 'ticket' || kind === 'manager') {
    const recap = String(value.recap),
      size = Buffer.byteLength(recap);
    value.recap_reference = null;
    if (size > VIEW_CONFIG.inline_recap_bytes) {
      value.recap = value.recap_preview;
      value.recap_reference = {
        owner: { kind, id },
        version: createHash('sha256').update(recap).digest('hex'),
        utf8_bytes: size,
      };
    }
  }
  return { kind, id, value } as ViewRecord;
}
/** The server's decision about a Ticket, with the one word for what it needs next. */
export type TicketPresentation = SharedTicketPresentation & { needs: TicketNeed };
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
  return NEED_BY_GROUP[ticket_group(value, attention, { lists: false })];
}
export function ticket_presentation(value: Fact, attention: Fact | null): TicketPresentation {
  return { ...decide_ticket_presentation(value, attention), needs: ticket_need(value, attention) };
}
export function eligibleForOwnerReview(value: Fact): boolean {
  return (
    ticket_presentation(value, null).awaiting_approval &&
    value.gating_field != null &&
    value.proposal_field != null &&
    value.proposal_created_at != null
  );
}
export function messageOwnerIsLive(kind: string, owner: Fact): boolean {
  if (kind === 'ticket') return !ticketIsTerminal(owner) && !owner.is_backlogged;
  return kind !== 'manager' || !owner.settled;
}
