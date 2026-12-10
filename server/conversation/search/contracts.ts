import { PlannerError } from '../../core/contracts.ts';
import { integerQuery, QueryIntegerError } from '../../list_reads/http.ts';

export const MESSAGE_SEARCH_INDEX = 'conversation_message_search';
export const SEARCH_MESSAGE_KINDS = "('prompt','agent_message','message_to_owner')";
export const SEARCH_SENDER_KINDS = ['owner', 'chief', 'manager', 'ticket', 'unidentified'] as const;
export type SearchSenderKind = (typeof SEARCH_SENDER_KINDS)[number];

export type SearchCaller = { kind: 'chief' | 'manager'; id: string };
export type SearchCursor = [created_at: number, conversation_id: string, sequence: number];
export interface SearchQuery {
  query: string;
  from: SearchSenderKind | null;
  since: number | null;
  before: number | null;
  cursor: SearchCursor | null;
  limit: number;
}
export interface SearchMessage {
  conversation_id: string;
  sequence: number;
  created_at: number;
  source_kind: 'chief' | 'manager' | 'ticket';
  source_id: string;
  title: string;
  sender_kind: SearchSenderKind | null;
  sender_label: string;
  excerpt: string;
}
export interface SearchResults {
  messages: SearchMessage[];
  next_cursor: string | null;
}

function date_bound(value: string | undefined, field: 'since' | 'before'): number | null {
  if (value === undefined) return null;
  const time = Date.parse(value + 'T00:00:00Z');
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(time) ||
    new Date(time).toISOString().slice(0, 10) !== value
  )
    throw new PlannerError('validation', `${field} must be a UTC date in YYYY-MM-DD format`);
  return time / 1000;
}

export function search_cursor(message: SearchMessage): string {
  return Buffer.from(
    JSON.stringify([message.created_at, message.conversation_id, message.sequence]),
  ).toString('base64url');
}

function read_cursor(token: string | undefined): SearchCursor | null {
  if (token === undefined) return null;
  try {
    if (token.length > 1024 || !/^[\w-]+$/.test(token)) throw new Error();
    const cursor: unknown = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
    if (
      !Array.isArray(cursor) ||
      cursor.length !== 3 ||
      !Number.isSafeInteger(cursor[0]) ||
      typeof cursor[1] !== 'string' ||
      cursor[1].length === 0 ||
      !Number.isSafeInteger(cursor[2]) ||
      cursor[2] < 1
    )
      throw new Error();
    return [cursor[0], cursor[1], cursor[2]];
  } catch {
    throw new PlannerError('validation', 'cursor must be a conversation search cursor');
  }
}

export function search_query(raw: Record<string, string | undefined>): SearchQuery {
  const { query, from } = raw;
  if (!query?.trim()) throw new PlannerError('validation', 'query must contain the text to find');
  if (from !== undefined && !SEARCH_SENDER_KINDS.some((kind) => kind === from))
    throw new PlannerError('validation', `from must be one of ${SEARCH_SENDER_KINDS.join(', ')}`);
  const since = date_bound(raw.since, 'since');
  const before = date_bound(raw.before, 'before');
  if (since !== null && before !== null && since >= before)
    throw new PlannerError('validation', 'since must be earlier than before');
  let limit: number;
  try {
    limit = integerQuery(raw.limit, 'limit') ?? 30;
  } catch (error) {
    if (!(error instanceof QueryIntegerError)) throw error;
    limit = NaN;
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new PlannerError('validation', 'limit must be an integer from 1 to 100');
  return {
    query: query.toLowerCase(),
    from: (from as SearchSenderKind | undefined) ?? null,
    since,
    before,
    cursor: read_cursor(raw.cursor),
    limit,
  };
}
