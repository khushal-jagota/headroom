import BetterSqlite3 from 'better-sqlite3';
import { assert_test_database_path } from '../../core/test_paths.ts';
import { message_content_from_stored, message_content_text } from '../message_content.ts';
import {
  MESSAGE_SEARCH_INDEX,
  SEARCH_MESSAGE_KINDS,
  search_cursor,
  type SearchCaller,
  type SearchMessage,
  type SearchQuery,
  type SearchResults,
  type SearchSenderKind,
} from './contracts.ts';

type SourceKind = SearchMessage['source_kind'];
type MessageKind = 'prompt' | 'agent_message' | 'message_to_owner';
interface StoredMessage extends Record<string, unknown> {
  sender?: { kind: SearchSenderKind };
  recipient?: { kind: SearchSenderKind };
  sender_label?: string;
  system_generated?: boolean;
}
interface MatchedEvent extends Omit<SearchMessage, 'sender_kind' | 'sender_label' | 'excerpt'> {
  kind: MessageKind;
  payload: string;
}

const CHIEF_CONVERSATIONS = `
  SELECT conversation_id, 'chief', 'chief', 'Chief' FROM agents
    WHERE agent_key='chief_of_staff' AND conversation_id IS NOT NULL
  UNION
  SELECT conversation_id, 'chief', 'chief', 'Chief' FROM conversations
    WHERE EXISTS (
      SELECT 1 FROM json_each(CASE WHEN json_valid(identity_environment_variables)
                                  THEN identity_environment_variables ELSE '[]' END)
      WHERE json_extract(value,'$[0]')='PLAN_ACTOR' AND json_extract(value,'$[1]')='chief'
    )`;
const MANAGER_CONVERSATIONS = `
  SELECT a.conversation_id, 'manager', m.id, m.title FROM managers m
    JOIN agents a ON a.agent_key='manager_' || m.id
    WHERE m.id=@caller_id AND a.conversation_id IS NOT NULL
  UNION
  SELECT h.conversation_id, 'manager', m.id, m.title FROM managers m
    JOIN conversation_history_catalog h ON h.owner_kind='manager' AND h.owner_id=m.id
    WHERE m.id=@caller_id`;

function search_sql(caller: SearchCaller, query: SearchQuery): string {
  const chief = caller.kind === 'chief';
  const assignment = chief ? '' : "AND t.manager_kind='manager' AND t.manager_id=@caller_id";
  return `
    WITH scope(conversation_id, source_kind, source_id, title) AS MATERIALIZED (
      ${chief ? CHIEF_CONVERSATIONS : MANAGER_CONVERSATIONS}
      UNION
      SELECT t.conversation_id, 'ticket', t.id, t.title FROM tickets t
        WHERE t.conversation_id IS NOT NULL ${assignment}
      UNION
      SELECT h.conversation_id, 'ticket', t.id, t.title FROM conversation_history_catalog h
        JOIN tickets t ON h.owner_id=t.id
        WHERE h.owner_kind='ticket' ${assignment}
    )
    SELECT e.conversation_id, e.sequence, e.created_at, s.source_kind, s.source_id, s.title,
           e.kind, e.payload
    FROM scope s CROSS JOIN conversation_events e INDEXED BY ${MESSAGE_SEARCH_INDEX}
      ON e.conversation_id=s.conversation_id
    WHERE e.kind IN ${SEARCH_MESSAGE_KINDS}
      ${query.since === null ? '' : 'AND e.created_at>=@since'}
      ${query.before === null ? '' : 'AND e.created_at<@before'}
      ${query.cursor === null ? '' : 'AND (e.created_at,e.conversation_id,e.sequence)<(@cursor_time,@cursor_id,@cursor_sequence)'}
      AND searchable_message(e.kind,e.payload,s.source_kind)
    ORDER BY e.created_at DESC,e.conversation_id DESC,e.sequence DESC
    LIMIT @limit`;
}

function sender_kind(
  kind: MessageKind,
  message: StoredMessage,
  source: SourceKind,
): SearchSenderKind | null {
  if (kind === 'agent_message') return source;
  if (message.sender) return message.sender.kind;
  // Older owner prompts predate stored principals. Use the same label as the conversation lens.
  return !message.recipient && !message.system_generated && message.sender_label === 'owner'
    ? 'owner'
    : null;
}

function text(message: StoredMessage): string {
  return message_content_text(message_content_from_stored(message));
}

function excerpt(body: string, query: string): string {
  const position = body.toLowerCase().indexOf(query);
  const start = Math.max(0, position - 45);
  const end = Math.min(body.length, start + 180);
  return (start === 0 ? '' : '…') + body.slice(start, end) + (end === body.length ? '' : '…');
}

export function search_messages(
  database_path: string,
  caller: SearchCaller,
  query: SearchQuery,
): SearchResults {
  const database = new BetterSqlite3(assert_test_database_path(database_path), {
    readonly: true,
    fileMustExist: true,
  });
  try {
    database.function(
      'searchable_message',
      (kind: MessageKind, payload: string, source_kind: SourceKind) => {
        const message = JSON.parse(payload) as StoredMessage;
        const sender = sender_kind(kind, message, source_kind);
        if (query.from !== null && sender !== query.from) return 0;
        if (source_kind !== 'ticket' && kind === 'prompt' && sender !== 'owner') return 0;
        return text(message).toLowerCase().includes(query.query) ? 1 : 0;
      },
    );
    // The limit plus one determines whether the next page exists without counting every hit.
    const [cursor_time, cursor_id, cursor_sequence] = query.cursor ?? [null, null, null];
    const rows = database.prepare<unknown[], MatchedEvent>(search_sql(caller, query)).all({
      caller_id: caller.id,
      since: query.since,
      before: query.before,
      cursor_time,
      cursor_id,
      cursor_sequence,
      limit: query.limit + 1,
    });
    const messages = rows.slice(0, query.limit).map(({ payload, kind, ...row }) => {
      const message = JSON.parse(payload) as StoredMessage;
      return {
        ...row,
        sender_kind: sender_kind(kind, message, row.source_kind),
        sender_label:
          kind === 'agent_message'
            ? row.source_kind === 'ticket'
              ? 'Worker'
              : row.title
            : (message.sender_label ?? 'Unknown sender'),
        excerpt: excerpt(text(message), query.query),
      };
    });
    return {
      messages,
      next_cursor: rows.length > query.limit ? search_cursor(messages.at(-1)!) : null,
    };
  } finally {
    database.close();
  }
}
