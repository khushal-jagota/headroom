import { scopeOf } from '../../core/authority/logic.ts';
import BetterSqlite3 from 'better-sqlite3';
import { assert_test_database_path } from '../../core/test_paths.ts';
import {
  search_cursor,
  type SearchCaller,
  type SearchMessage,
  type SearchQuery,
  type SearchResults,
} from './contracts.ts';
import { quote_search_term } from './match.ts';
import { EXACT_MESSAGE_INDEX, STEMMED_MESSAGE_INDEX } from './storage.ts';

type SearchIndex = typeof EXACT_MESSAGE_INDEX | typeof STEMMED_MESSAGE_INDEX;
interface Hit extends Omit<SearchMessage, 'sender_label' | 'excerpt'> {
  id: number;
  kind: string;
}
interface RankedHit extends Hit {
  score: number;
}
interface IndexedHit extends Hit {
  index: SearchIndex;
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
    WHERE (@caller_id IS NULL OR m.id=@caller_id) AND a.conversation_id IS NOT NULL
  UNION
  SELECT h.conversation_id, 'manager', m.id, m.title FROM managers m
    JOIN conversation_history_catalog h ON h.owner_kind='manager' AND h.owner_id=m.id
    WHERE (@caller_id IS NULL OR m.id=@caller_id)`;

function scope_sql(caller: SearchCaller): string {
  const scope = scopeOf(caller);
  const personal = scope.everything
    ? [CHIEF_CONVERSATIONS, MANAGER_CONVERSATIONS].join(' UNION ')
    : scope.manager !== null
      ? MANAGER_CONVERSATIONS
      : '';
  const ownership =
    scope.manager !== null
      ? "AND t.manager_kind='manager' AND t.manager_id=@caller_id"
      : scope.ticket !== null
        ? 'AND t.id=@caller_id'
        : '';
  return `scope(conversation_id,source_kind,source_id,title) AS MATERIALIZED (
    ${personal ? personal + ' UNION' : ''}
    SELECT t.conversation_id,'ticket',t.id,t.title FROM tickets t
      WHERE t.conversation_id IS NOT NULL ${ownership}
    UNION
    SELECT h.conversation_id,'ticket',t.id,t.title FROM conversation_history_catalog h
      JOIN tickets t ON h.owner_kind='ticket' AND h.owner_id=t.id ${ownership}
  )`;
}

const sender_kind = "CASE WHEN d.kind='agent_message' THEN s.source_kind ELSE d.sender_kind END";
const hit_columns = `d.id,d.conversation_id,d.sequence,d.created_at,s.source_kind,s.source_id,
  s.title,d.kind,${sender_kind} AS sender_kind`;
const by_date = 'd.created_at DESC,d.conversation_id DESC,d.sequence DESC';
const before_cursor =
  '(d.created_at,d.conversation_id,d.sequence)<(@cursor_time,@cursor_id,@cursor_sequence)';

function search_filters(query: SearchQuery): string {
  return `(s.source_kind='ticket' OR d.kind<>'prompt' OR d.sender_kind='owner')
    ${query.since === null ? '' : 'AND d.created_at>=@since'}
    ${query.before === null ? '' : 'AND d.created_at<@before'}
    ${query.from === null ? '' : `AND (${sender_kind})=@from`}`;
}

function ranked_sql(
  scope: string,
  filters: string,
  index: SearchIndex,
  position: 'start' | 'anchor' | 'continue',
): string {
  return `WITH ${scope}
    SELECT ${hit_columns},bm25(${index},1,0) AS score
    FROM ${index}
    CROSS JOIN conversation_search_documents d ON d.id=${index}.rowid
    CROSS JOIN scope s ON s.conversation_id=d.conversation_id
    WHERE ${index} MATCH @match AND ${filters}
    ${
      position === 'anchor'
        ? `AND ${index}.rowid=(
      SELECT id FROM conversation_search_documents
      WHERE conversation_id=@cursor_id AND sequence=@cursor_sequence
    ) AND d.created_at=@cursor_time`
        : ''
    }
    ${position === 'continue' ? `AND (score>@score OR (score=@score AND ${before_cursor}))` : ''}
    ${
      index === STEMMED_MESSAGE_INDEX && position !== 'anchor'
        ? `AND d.id NOT IN (
      SELECT rowid FROM ${EXACT_MESSAGE_INDEX} WHERE ${EXACT_MESSAGE_INDEX} MATCH @match
    )`
        : ''
    }
    ORDER BY score ASC,${by_date}
    LIMIT @limit`;
}

function newest_sql(scope: string, filters: string, query: SearchQuery): string {
  const exact = `SELECT rowid,1 FROM ${EXACT_MESSAGE_INDEX} WHERE ${EXACT_MESSAGE_INDEX} MATCH @match`;
  const hits = query.match.include_stems
    ? `${exact} UNION ALL
      SELECT rowid,0 FROM ${STEMMED_MESSAGE_INDEX} WHERE ${STEMMED_MESSAGE_INDEX} MATCH @match`
    : exact;
  return `WITH ${scope},
    hits(id,exact_match) AS (${hits}),
    matches(id,exact_match) AS (SELECT id,max(exact_match) FROM hits GROUP BY id)
    SELECT ${hit_columns},matches.exact_match
    FROM matches
    CROSS JOIN conversation_search_documents d ON d.id=matches.id
    CROSS JOIN scope s ON s.conversation_id=d.conversation_id
    WHERE ${filters} ${query.cursor === null ? '' : `AND ${before_cursor}`}
    ORDER BY ${by_date}
    LIMIT @limit`;
}

function search_hits(
  database: BetterSqlite3.Database,
  caller: SearchCaller,
  query: SearchQuery,
): IndexedHit[] | null {
  const scope = scope_sql(caller);
  let match = query.match.expression;
  // Workers have a narrow scope. Intersect its postings before visiting the matches.
  if (scopeOf(caller).ticket !== null) {
    const keys = database
      .prepare<unknown[], { key: string }>(
        `WITH ${scope} SELECT DISTINCT hex(conversation_id) AS key FROM scope`,
      )
      .all({ caller_id: caller.id });
    if (!keys.length) return [];
    match +=
      ' AND conversation : (' + keys.map(({ key }) => quote_search_term(key)).join(' OR ') + ')';
  }
  const [cursor_time, cursor_id, cursor_sequence] = query.cursor ?? [];
  const parameters = {
    match,
    cursor_time,
    cursor_id,
    cursor_sequence,
    caller_id: scopeOf(caller).everything ? null : caller.id,
    from: query.from,
    since: query.since,
    before: query.before,
    limit: query.limit + 1,
  };
  const filters = search_filters(query);
  if (query.sort === 'newest') {
    return database
      .prepare<unknown[], Hit & { exact_match: number }>(newest_sql(scope, filters, query))
      .all(parameters)
      .map(({ exact_match, ...hit }) => ({
        ...hit,
        index: exact_match ? EXACT_MESSAGE_INDEX : STEMMED_MESSAGE_INDEX,
      }));
  }

  const indexes = query.match.include_stems
    ? ([EXACT_MESSAGE_INDEX, STEMMED_MESSAGE_INDEX] as const)
    : ([EXACT_MESSAGE_INDEX] as const);
  let after: { score: number; index: SearchIndex } | undefined;
  if (query.cursor !== null) {
    // Recompute the anchor in this read snapshot to use the current BM25 statistics.
    // The cursor carries an event reference, so it never supplies a score or scope.
    for (const index of indexes) {
      const row = database
        .prepare<unknown[], RankedHit>(ranked_sql(scope, filters, index, 'anchor'))
        .get(parameters);
      if (row) {
        after = { score: row.score, index };
        break;
      }
    }
    if (!after) return null;
  }

  const hits: IndexedHit[] = [];
  for (const index of indexes) {
    if (index === EXACT_MESSAGE_INDEX && after?.index === STEMMED_MESSAGE_INDEX) continue;
    const position = after?.index === index ? 'continue' : 'start';
    const rows = database
      .prepare<unknown[], RankedHit>(ranked_sql(scope, filters, index, position))
      .all({ ...parameters, score: after?.score, limit: parameters.limit - hits.length });
    hits.push(...rows.map(({ score: _score, ...hit }) => ({ ...hit, index })));
    if (hits.length === parameters.limit) break;
  }
  return hits;
}

const excerpt_before = '⟦';
const excerpt_after = '⟧';

function short_excerpt(excerpt: string): string {
  const limit = 320;
  if (excerpt.length <= limit) return excerpt;
  const first_match = excerpt.indexOf(excerpt_before);
  const start = Math.max(0, first_match - 60);
  const end = Math.min(excerpt.length, start + limit);
  const frame = excerpt.slice(start, end);
  const closes_match = frame.lastIndexOf(excerpt_after) >= frame.lastIndexOf(excerpt_before);
  return (
    (start ? '…' : '') +
    frame +
    (closes_match ? '' : excerpt_after) +
    (end < excerpt.length ? '…' : '')
  );
}

function search_page(
  database: BetterSqlite3.Database,
  caller: SearchCaller,
  query: SearchQuery,
): SearchResults | null {
  const hits = search_hits(database, caller, query);
  if (hits === null) return null;
  const snippets = {
    [EXACT_MESSAGE_INDEX]: database.prepare<[string, number], { rowid: number; excerpt: string }>(
      snippet_sql(EXACT_MESSAGE_INDEX),
    ),
    [STEMMED_MESSAGE_INDEX]: database.prepare<[string, number], { rowid: number; excerpt: string }>(
      snippet_sql(STEMMED_MESSAGE_INDEX),
    ),
  };
  const sender_label = database.prepare<[string, number], { label: string | null }>(
    "SELECT json_extract(payload,'$.sender_label') AS label FROM conversation_events WHERE conversation_id=? AND sequence=?",
  );
  const messages = hits.slice(0, query.limit).map(({ id, kind, index, ...hit }) => {
    const snippet = snippets[index].get(query.match.expression, id);
    if (snippet?.rowid !== id) throw new Error('Search excerpt does not belong to the result');
    const label =
      kind === 'agent_message'
        ? hit.source_kind === 'ticket'
          ? 'Worker'
          : hit.title
        : (sender_label.get(hit.conversation_id, hit.sequence)?.label ?? 'Unknown sender');
    return { ...hit, sender_label: label, excerpt: short_excerpt(snippet.excerpt) };
  });
  return {
    messages,
    next_cursor:
      hits.length > query.limit ? search_cursor(query.cursor_key, messages.at(-1)!) : null,
  };
}

function snippet_sql(index: SearchIndex): string {
  // The driver binds JS numbers as REAL. FTS5 only applies integer rowid constraints.
  return `SELECT rowid,snippet(${index},0,'${excerpt_before}','${excerpt_after}','…',26) AS excerpt
    FROM ${index} WHERE ${index} MATCH ? AND rowid=CAST(? AS INTEGER)`;
}

export function search_messages(
  database_path: string,
  caller: SearchCaller,
  query: SearchQuery,
): SearchResults | null {
  const database = new BetterSqlite3(assert_test_database_path(database_path), {
    readonly: true,
    fileMustExist: true,
  });
  try {
    return database.transaction(() => search_page(database, caller, query))();
  } finally {
    database.close();
  }
}
