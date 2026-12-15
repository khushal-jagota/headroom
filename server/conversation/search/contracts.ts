import { createHash } from 'node:crypto';
import { PlannerError } from '../../core/contracts.ts';
import { integerQuery, QueryIntegerError } from '../../list_reads/http.ts';
import { message_match, type MessageMatch } from './match.ts';

export const SEARCH_SENDER_KINDS = ['owner', 'chief', 'manager', 'ticket', 'unidentified'] as const;
export type SearchSenderKind = (typeof SEARCH_SENDER_KINDS)[number];

export const SEARCH_SORTS = ['relevance', 'newest'] as const;
export type SearchSort = (typeof SEARCH_SORTS)[number];
export type SearchCaller = { kind: 'owner' | 'chief' | 'manager' | 'ticket'; id: string };
export type SearchCursor = [created_at: number, conversation_id: string, sequence: number];
export interface SearchQuery {
  match: MessageMatch;
  sort: SearchSort;
  cursor_key: string;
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

type MessageReference = Pick<SearchMessage, 'created_at' | 'conversation_id' | 'sequence'>;

export function search_cursor(key: string, message: MessageReference): string {
  return Buffer.from(
    JSON.stringify([key, message.created_at, message.conversation_id, message.sequence]),
  ).toString('base64url');
}

function read_cursor(token: string | undefined, key: string): SearchCursor | null {
  if (token === undefined) return null;
  try {
    if (token.length > 1024 || !/^[\w-]+$/.test(token)) throw new Error();
    const cursor: unknown = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
    if (
      !Array.isArray(cursor) ||
      cursor.length !== 4 ||
      cursor[0] !== key ||
      !Number.isSafeInteger(cursor[1]) ||
      typeof cursor[2] !== 'string' ||
      cursor[2].length === 0 ||
      !Number.isSafeInteger(cursor[3]) ||
      cursor[3] < 1
    )
      throw new Error();
    return [cursor[1], cursor[2], cursor[3]];
  } catch {
    throw new PlannerError('validation', 'cursor must match the search query, filters, and sort');
  }
}

export function search_query(raw: Record<string, string | undefined>): SearchQuery {
  const match = message_match(raw.query ?? '');
  const from = raw.from ?? null;
  const sort = raw.sort ?? 'relevance';
  if (sort !== 'relevance' && sort !== 'newest')
    throw new PlannerError('validation', 'sort must be relevance or newest');
  if (from !== null && !SEARCH_SENDER_KINDS.some((kind) => kind === from))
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
  const cursor_key = createHash('sha256')
    .update(JSON.stringify([match.expression, match.include_stems, from, since, before, sort]))
    .digest('base64url');
  return {
    match,
    from: from as SearchSenderKind | null,
    sort,
    cursor_key,
    since,
    before,
    cursor: read_cursor(raw.cursor, cursor_key),
    limit,
  };
}
