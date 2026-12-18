/** Shared selected-view wire contract. */
import type { ViewMessageReceipt } from '../../../web/src/lib/conversation/view/contracts.ts';
export type * from '../../../web/src/lib/conversation/view/contracts.ts';
export {
  CONVERSATION_VIEW_LENSES,
  VIEW_PROTOCOL_VERSION,
  VIEW_PROJECTION_VERSION,
} from '../../../web/src/lib/conversation/view/contracts.ts';

/** Visible messages in an event page, keyed by their original sequence. */
export type HistoryMessageRows = Record<string, ViewMessageReceipt['fate'] | 'agent_message'>;
