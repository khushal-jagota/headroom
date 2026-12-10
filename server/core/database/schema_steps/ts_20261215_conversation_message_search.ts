import {
  MESSAGE_SEARCH_INDEX,
  SEARCH_MESSAGE_KINDS,
} from '../../../conversation/search/contracts.ts';
import type { SchemaStepBody } from './contracts.ts';

export const conversation_message_search_step: SchemaStepBody = {
  revision: 'ts_20261215_conversation_message_search',
  apply(tx) {
    tx.run(
      `CREATE INDEX ${MESSAGE_SEARCH_INDEX}
       ON conversation_events (conversation_id, created_at DESC, sequence DESC)
       WHERE kind IN ${SEARCH_MESSAGE_KINDS}`,
    );
  },
};
