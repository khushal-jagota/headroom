/**
 * Canonical server-owned Review queue contracts.
 *
 * One server read (`GET /api/review/queue`) evaluates eligibility, order, per-part skip state,
 * canonical identities, skip marks, and exact counts. Web, desktop, iPhone, CLI (`panels review`),
 * and the iPhone Live Activity all consume this single source of truth.
 */
import type {
  PendingAsk,
  ViewContentReference,
} from '../../../web/src/lib/navigation/contracts.ts';
import type { ReviewSkipMarks } from '../../review_skips/contracts.ts';

export interface ReviewQueueProposal {
  /** Canonical proposal identity: JSON array [ticket_id, field, proposal_field, waiting_since, proposal_id]. */
  identity: string;
  ticket_id: string;
  field: string;
  proposal_field: string;
  title: string;
  waiting_since: number;
  proposal_id: number;
  skipped: boolean;
  skip_mark: ReviewSkipMarks;
}

export interface ReviewQueueMessage {
  conversation_id: string;
  address_id: string;
  address_current: boolean;
  owner_kind: 'ticket' | 'manager' | 'chief';
  owner_id: string;
  title: string;
  waiting_since: number;
  owner_read_through_sequence: number;
  latest_sequence: number | null;
  recap: string;
  recap_reference: ViewContentReference | null;
  skipped: boolean;
  skip_mark: ReviewSkipMarks;
}

export interface ReviewQueueAsk {
  conversation_id: string;
  address_id: string | null;
  owner_kind: 'ticket' | 'manager' | 'chief';
  owner_id: string;
  title: string;
  waiting_since: number;
  recap: string;
  recap_reference: ViewContentReference | null;
  pending_ask: PendingAsk | null;
  skipped: boolean;
  skip_mark: ReviewSkipMarks;
}

export interface ReviewQueueTicketEntry {
  kind: 'ticket';
  id: string;
  title: string;
  stage: string;
  /** Null means the Chief, even when the Ticket has a project. */
  manager_id: string | null;
  /** The Ticket's project, which is its Manager's. Null for a Chief Ticket with no project. */
  project_id: string | null;
  waiting_since: number;
  /** True when every waiting part on this Ticket is skipped. */
  skipped: boolean;
  /** Combined skip marks covering every waiting part on this Ticket. */
  skip_mark: ReviewSkipMarks;
  proposal: ReviewQueueProposal | null;
  messages: ReviewQueueMessage[];
  ask: ReviewQueueAsk | null;
}

export interface ReviewQueueConversationEntry {
  kind: 'conversation';
  id: string;
  address_id: string;
  owner_kind: 'manager' | 'chief';
  owner_id: string;
  /** The Manager's project. Null for the Chief, which belongs to no project. */
  project_id: string | null;
  title: string;
  waiting_since: number;
  /** True when every waiting part on this conversation is skipped. */
  skipped: boolean;
  /** Combined skip marks covering every waiting part on this conversation. */
  skip_mark: ReviewSkipMarks;
  message: ReviewQueueMessage | null;
  ask: ReviewQueueAsk | null;
}

export type ReviewQueueEntry = ReviewQueueTicketEntry | ReviewQueueConversationEntry;

export interface ReviewQueueCounts {
  /** Web/desktop card counts (one card per Ticket; one card per Manager/Chief message or ask). */
  new_entries: number;
  skipped_entries: number;
  /** Atomic card counts (iPhone and Live Activity: proposal, each unread run, and ask). */
  new_cards: number;
  skipped_cards: number;
}

export type ReviewQueueResponse =
  | {
      available: true;
      installation_id: string | null;
      counts: ReviewQueueCounts;
      entries: ReviewQueueEntry[];
    }
  | {
      available: false;
      installation_id: null;
      counts: null;
      entries: [];
    };
