/** Incremental memberships and aggregates, inside the canonical source transaction. */
import { notice_after_commit } from '../../core/database/index.ts';
import { ATTENTION_CHANGED } from '../../core/changes/index.ts';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type {
  NavigationRecord,
  RecordKey,
  RecordKind,
} from '../../../web/src/lib/navigation/contracts.ts';
import { compact, digest, ORDERING_GENERATION } from '../logic/json.ts';
import { SCHEMA_VERSION } from '../contracts.ts';
import type { Fact, Key, Membership, ProjectionMetadata } from './contracts.ts';
import { VIEW_CONFIG } from './configuration.ts';
import {
  GROUPS,
  eligibleForOwnerReview,
  project,
  sectionKey,
  ticket_presentation,
} from './logic.ts';
import { binaryCompare, sortKey } from './ordering.ts';
import {
  canonicalReviewAddress,
  messageWaitingSince,
  record,
  ticketReviewMessage,
  reviewOwnerIsLive,
} from './review.ts';
export { record } from './review.ts';
import { reorderGroup } from './ordered.ts';
import type { OrderedGroup } from './ordered.ts';

const keyString = (key: Key): string => compact(key);
function attention(sql: ReadSql, conversation: string | null | undefined): Fact | null {
  return conversation ? (record(sql, ['conversation', conversation])?.attention ?? null) : null;
}
/**
 * When the owner's running turn began to wait on an ask, or null if it is not waiting. Only an
 * owner's current conversation can ask, even when a block defers its messages.
 */
export function askWaitingSince(
  sql: ReadSql,
  kind: string,
  owner: Fact,
  conversationId: string | null | undefined,
): number | null {
  if (
    !conversationId ||
    owner.conversation_id !== conversationId ||
    !reviewOwnerIsLive(sql, kind, owner, 'request')
  )
    return null;
  const conversation = record(sql, ['conversation', conversationId]);
  if (!conversation?.attention?.current?.awaiting_answer) return null;
  // An ask raised before the record held its time waits last, because nothing says how long it has.
  return typeof conversation.latest_ask_at === 'number'
    ? conversation.latest_ask_at
    : Number.MAX_SAFE_INTEGER;
}
/** One index row per Ticket or conversation, one badge count per web card. */
function reviewCardTimes(sql: ReadSql, [kind, id]: Key, value: Fact): number[] {
  if (kind === 'ticket') {
    const message = ticketReviewMessage(sql, id, value);
    const waiting = message ? [message.waiting_since] : [];
    if (eligibleForOwnerReview(value)) waiting.push(Number(value.proposal_created_at));
    const ask = askWaitingSince(sql, kind, value, value.conversation_id);
    if (ask !== null) waiting.push(ask);
    return waiting.length ? [Math.min(...waiting)] : [];
  }
  if (kind !== 'address' || value.owner_kind === 'ticket') return [];
  const conversationId = String(value.conversation_id);
  const owner = record(sql, [value.owner_kind, value.owner_id]);
  if (
    !owner ||
    !reviewOwnerIsLive(sql, value.owner_kind, owner) ||
    canonicalReviewAddress(sql, conversationId) !== id
  )
    return [];
  const conversation = record(sql, ['conversation', conversationId]);
  if (!conversation) throw new Error('navigation conversation is absent');
  const times: number[] = [];
  const messageTime = messageWaitingSince(conversation);
  if (messageTime !== null) times.push(messageTime);
  const ask = askWaitingSince(sql, value.owner_kind, owner, conversationId);
  if (ask !== null) times.push(ask);
  return times;
}
type FreshMetadata = ProjectionMetadata & { reviewRank: number | null };
function metadata(sql: ReadSql, key: Key, value: Fact, content_hash: string): FreshMetadata {
  const [kind, id] = key;
  const conversation_id = value.conversation_id ?? null;
  const parent: readonly [string | null, string | null] =
    kind === 'ticket'
      ? value.manager_kind === 'chief'
        ? ['chief', 'chief']
        : ['manager', value.manager_id]
      : [value.parent_kind ?? null, value.parent_id ?? null];
  const times = reviewCardTimes(sql, key, value);
  const knowledge = kind === 'conversation' ? value.attention : attention(sql, conversation_id);
  return {
    kind,
    id,
    content_hash,
    conversation_id,
    parent_kind: parent[0],
    parent_id: parent[1],
    owner_kind: value.owner_kind ?? null,
    owner_id: value.owner_id ?? null,
    project_id: value.project_id ?? null,
    working: Number(!!knowledge?.current?.signal.working),
    out_claim: Number(!!value.worker_step_claim_out),
    review: times.length,
    reviewRank: times.length ? Math.min(...times) : null,
    unread: Number(
      kind === 'address' &&
        !!knowledge?.durable.message_for_owner &&
        record(sql, [value.owner_kind, value.owner_id]) !== null,
    ),
    settled: Number(!!value.settled),
  };
}
function members(sql: ReadSql, key: Key, value: Fact, metadata: FreshMetadata): Membership[] {
  const [kind, id] = key;
  const result = new Map<string, Membership>();
  const parent: Key = [String(metadata.parent_kind), String(metadata.parent_id)];
  const knowledge = attention(sql, value.conversation_id);
  const signal = knowledge?.current ?? null;
  const doneAt =
    kind === 'ticket' && value.terminal
      ? sql.get<{ done_at: number | null }>('SELECT done_at FROM tickets WHERE id=?', [id])?.done_at
      : null;
  for (const locale of VIEW_CONFIG.locales) {
    const title = sortKey(String(value.title ?? ''), 'base');
    const identityKey = sortKey(id, 'variant');
    function add(
      section: string,
      owner: Key | null,
      grouping = 'all',
      childFilter = 'all',
      rank = 0,
      title_key = title,
      id_key = identityKey,
    ): void {
      const row: Membership = {
        section_key: sectionKey(section, owner, grouping, childFilter),
        profile: 'current',
        locale,
        kind: kind as RecordKind,
        id,
        rank,
        title_key,
        id_key,
      };
      result.set(memberIdentity(row), row);
    }
    if (kind === 'manager') {
      add(
        value.settled ? 'settled' : 'rail_parents',
        null,
        'all',
        'all',
        value.settled ? -Number(value.updated_at) : Number(value.sidebar_position),
        sortKey('', 'binary'),
      );
    } else if (kind === 'ticket') {
      const broken = 'integrity_error' in value;
      const parentValue = record(sql, parent);
      const childGroup = ticket_presentation(value, signal, !!parentValue?.settled).group;
      const childFilter =
        childGroup === 'done' ? 'done' : childGroup === 'backlog' ? 'backlogged' : 'active';
      const rank = parent[0] === 'chief' ? Number(value.created_at) : -Number(value.updated_at);
      const childTitle = parent[0] === 'chief' ? sortKey('', 'binary') : title;
      const childId = parent[0] === 'chief' ? sortKey(id, 'binary') : identityKey;
      if (broken || parent[0] !== 'chief' || childFilter === 'done' || !value.terminal) {
        for (const filtering of ['all', childFilter])
          for (const grouping of ['all', childGroup]) {
            if (doneAt != null && (filtering === 'done' || grouping === 'done')) {
              add(
                'children',
                parent,
                grouping,
                filtering,
                -doneAt,
                sortKey('', 'binary'),
                sortKey(id, 'binary'),
              );
              continue;
            }
            const grouped = parent[0] !== 'chief' && filtering === 'active' && grouping === 'all';
            add(
              'children',
              parent,
              grouping,
              filtering,
              grouped ? GROUPS.indexOf(childGroup) : rank,
              grouped
                ? sortKey(String(value.title ?? ''), 'base', -Number(value.updated_at))
                : childTitle,
              childId,
            );
          }
      }
      const eligible =
        childGroup !== 'blocked' && (broken || (childFilter === 'active' && !parentValue?.settled));
      if (eligible) {
        for (const grouping of ['all', childGroup]) {
          add(
            'rail_tickets',
            parent,
            grouping,
            'all',
            grouping === 'all' ? GROUPS.indexOf(childGroup) : 0,
            sortKey(String(value.title ?? ''), 'base', -Number(value.updated_at)),
          );
        }
      }
    } else if (kind === 'address' && metadata.unread) {
      add('unread', null, 'all', 'all', -Number(!!value.current), sortKey('', 'binary'));
      const owner: Key = [value.owner_kind, value.owner_id];
      if (owner[0] === 'ticket')
        add('unread', owner, 'all', 'all', -Number(!!value.current), sortKey('', 'binary'));
      const ownerRecord = record(sql, owner);
      if (
        value.parent_kind != null &&
        keyString(parent) !== keyString(owner) &&
        !ownerRecord?.is_backlogged
      ) {
        add('unread', parent, 'all', 'all', -Number(!!value.current), sortKey('', 'binary'));
      }
    }
    if (metadata.reviewRank !== null)
      add(
        'review',
        null,
        'all',
        'all',
        metadata.reviewRank,
        sortKey(kind === 'ticket' ? 'ticket' : 'message', 'binary'),
        sortKey(kind === 'ticket' ? id : String(value.conversation_id), 'binary'),
      );
  }
  return [...result.values()];
}
function memberIdentity(row: Membership): string {
  return compact([
    row.section_key,
    row.profile,
    row.locale,
    row.kind,
    row.id,
    row.rank,
    row.title_key.toString('hex'),
    row.id_key.toString('hex'),
  ]);
}
function globalDelta(tx: TransactionSql, name: string, amount: number): void {
  if (!amount) return;
  if (amount > 0)
    tx.run(
      'INSERT INTO navigation_view_globals(name,value) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET value=value+excluded.value',
      [name, amount],
    );
  else tx.run('UPDATE navigation_view_globals SET value=value+? WHERE name=?', [amount, name]);
}
function countDelta(tx: TransactionSql, row: Membership, amount: number): void {
  if (amount > 0)
    tx.run(
      'INSERT INTO navigation_view_counts(section_key,profile,locale,value) VALUES(?,?,?,?) ON CONFLICT(section_key,profile,locale) DO UPDATE SET value=value+excluded.value',
      [row.section_key, row.profile, row.locale, amount],
    );
  else
    tx.run(
      'UPDATE navigation_view_counts SET value=value+? WHERE section_key=? AND profile=? AND locale=?',
      [amount, row.section_key, row.profile, row.locale],
    );
}
function prepared(sql: ReadSql): boolean {
  return !!sql.get("SELECT 1 FROM sqlite_master WHERE name='navigation_view_meta'");
}
export function updateProjection(
  tx: TransactionSql,
  upserts: readonly NavigationRecord[],
  deletes: readonly Pick<RecordKey, 'kind' | 'id'>[],
  initializing = false,
): void {
  if (!prepared(tx)) return;
  const continuity = tx.get<{ epoch: string; revision: number }>(
    'SELECT epoch,revision FROM navigation_meta',
  )!;
  const meta = tx.get<{ epoch: string; ordering_generation: string }>(
    'SELECT epoch,ordering_generation FROM navigation_view_meta',
  );
  if (
    !initializing &&
    (!meta || meta.epoch !== continuity.epoch || meta.ordering_generation !== ORDERING_GENERATION)
  )
    return;
  const changed = new Map<string, Key>();
  const sameSettlement = new Set<string>();
  for (const item of deletes)
    if (item.kind !== 'totals') changed.set(keyString([item.kind, item.id]), [item.kind, item.id]);
  for (const item of upserts) {
    if (item.kind === 'totals') continue;
    const old = tx.get<Pick<ProjectionMetadata, 'content_hash' | 'settled'>>(
      'SELECT content_hash,settled FROM navigation_view_index WHERE kind=? AND id=?',
      [item.kind, item.id],
    );
    if (item.kind === 'manager' && old?.settled === Number(item.value.settled))
      sameSettlement.add(item.id);
    if (!old || old.content_hash !== digest(project(item, false, true)))
      changed.set(keyString([item.kind, item.id]), [item.kind, item.id]);
  }
  const affected = new Map(changed);
  function affect(rows: { kind: string; id: string }[]): void {
    for (const row of rows) affected.set(keyString([row.kind, row.id]), [row.kind, row.id]);
  }
  for (const [kind, id] of changed.values()) {
    if (kind === 'conversation')
      affect(
        tx.all(
          'SELECT kind,id FROM navigation_view_index WHERE conversation_id=? ORDER BY kind,id',
          [id],
        ),
      );
    if (['ticket', 'manager', 'chief'].includes(kind))
      affect(
        tx.all(
          'SELECT kind,id FROM navigation_view_index WHERE owner_kind=? AND owner_id=? ORDER BY kind,id',
          [kind, id],
        ),
      );
    if (kind === 'manager' && !sameSettlement.has(id))
      affect(
        tx.all(
          "SELECT kind,id FROM navigation_view_index WHERE parent_kind='manager' AND parent_id=? ORDER BY kind,id",
          [id],
        ),
      );
  }
  const addressConversations = new Set<string>();
  for (const key of affected.values()) {
    if (key[0] !== 'address') continue;
    const value = record(tx, key);
    const old = tx.get<{ conversation_id: string | null }>(
      'SELECT conversation_id FROM navigation_view_index WHERE kind=? AND id=?',
      [...key],
    );
    if (value) addressConversations.add(String(value.conversation_id));
    if (old?.conversation_id) addressConversations.add(old.conversation_id);
  }
  for (const id of addressConversations) {
    affect(
      tx.all<{ kind: string; id: string }>(
        "SELECT kind,id FROM navigation_records INDEXED BY navigation_address_conversation WHERE kind='address' AND json_extract(value,'$.conversation_id')=? ORDER BY id",
        [id],
      ),
    );
  }
  for (const key of [...affected.values()]) {
    if (key[0] !== 'address') continue;
    const value = record(tx, key);
    const old = tx.get<{ owner_kind: string | null; owner_id: string | null }>(
      'SELECT owner_kind,owner_id FROM navigation_view_index WHERE kind=? AND id=?',
      [...key],
    );
    if (old?.owner_kind === 'ticket' && old.owner_id)
      affected.set(keyString(['ticket', old.owner_id]), ['ticket', old.owner_id]);
    if (value?.owner_kind === 'ticket')
      affected.set(keyString(['ticket', value.owner_id]), ['ticket', value.owner_id]);
  }
  const sections = new Set<string>();
  const orderedGroups = new Map<string, OrderedGroup>();
  function reorder(row: Membership): void {
    const group: OrderedGroup = [row.section_key, row.profile, row.locale];
    orderedGroups.set(compact(group), group);
  }
  const pointerIds = new Set(
    [...changed.values()].filter(([kind]) => kind === 'conversation').map(([, id]) => id),
  );
  let globalsChanged = false;
  const sorted = [...affected.values()].sort(
    ([ak, ai], [bk, bi]) => binaryCompare(ak, bk) || binaryCompare(ai, bi),
  );
  for (const key of sorted) {
    const old =
      tx.get<ProjectionMetadata>('SELECT * FROM navigation_view_index WHERE kind=? AND id=?', [
        ...key,
      ]) ?? null;
    const value = record(tx, key);
    const fresh =
      value === null
        ? null
        : metadata(
            tx,
            key,
            value,
            digest(project({ kind: key[0], id: key[1], value } as NavigationRecord, false, true)),
          );
    for (const candidate of [old, fresh])
      if (
        candidate &&
        ['ticket', 'manager', 'chief', 'address'].includes(candidate.kind) &&
        candidate.conversation_id
      )
        pointerIds.add(candidate.conversation_id);
    const oldMembers = new Map(
      tx
        .all<Membership>(
          'SELECT * FROM navigation_view_memberships WHERE kind=? AND id=? ORDER BY section_key,profile,locale',
          [...key],
        )
        .map((row) => [memberIdentity(row), row]),
    );
    const newMembers = new Map(
      (fresh && value ? members(tx, key, value, fresh) : []).map((row) => [
        memberIdentity(row),
        row,
      ]),
    );
    const reviewSection = sectionKey('review', null);
    if (
      [...oldMembers.values(), ...newMembers.values()].some(
        (row) => row.section_key === reviewSection,
      )
    ) {
      sections.add(reviewSection);
      // A blocker can change the Live Activity's cards without a new message or alert.
      if (!initializing && key[0] === 'ticket' && changed.has(keyString(key)))
        notice_after_commit(tx, ATTENTION_CHANGED);
    }
    for (const [identity, row] of oldMembers)
      if (!newMembers.has(identity)) {
        tx.run(
          'DELETE FROM navigation_view_memberships WHERE section_key=? AND profile=? AND locale=? AND kind=? AND id=?',
          [row.section_key, row.profile, row.locale, row.kind, row.id],
        );
        countDelta(tx, row, -1);
        sections.add(row.section_key);
        reorder(row);
      }
    for (const [identity, row] of newMembers)
      if (!oldMembers.has(identity)) {
        tx.run('INSERT OR REPLACE INTO navigation_view_memberships VALUES(?,?,?,?,?,?,?,?)', [
          row.section_key,
          row.profile,
          row.locale,
          row.kind,
          row.id,
          row.rank,
          row.title_key,
          row.id_key,
        ]);
        countDelta(tx, row, 1);
        sections.add(row.section_key);
        reorder(row);
      }
    for (const [name, field] of [
      ['out_claims', 'out_claim'],
      ['settled', 'settled'],
      ['review', 'review'],
    ] as const) {
      const difference = (fresh?.[field] ?? 0) - (old?.[field] ?? 0);
      globalDelta(tx, name, difference);
      globalsChanged ||= difference !== 0;
    }
    if (fresh)
      tx.run('INSERT OR REPLACE INTO navigation_view_index VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)', [
        fresh.kind,
        fresh.id,
        fresh.content_hash,
        fresh.conversation_id,
        fresh.parent_kind,
        fresh.parent_id,
        fresh.owner_kind,
        fresh.owner_id,
        fresh.project_id,
        fresh.working,
        fresh.out_claim,
        fresh.review,
        fresh.unread,
        fresh.settled,
      ]);
    else tx.run('DELETE FROM navigation_view_index WHERE kind=? AND id=?', [...key]);
  }
  for (const group of orderedGroups.values()) reorderGroup(tx, group);
  for (const id of pointerIds) {
    const oldUnread = tx.get<{ reference_count: number }>(
      'SELECT reference_count FROM navigation_view_unread_conversations WHERE conversation_id=?',
      [id],
    );
    const unread = tx.get<{ count: number }>(
      "SELECT count(*) AS count FROM navigation_view_index WHERE conversation_id=? AND kind='address' AND unread=1",
      [id],
    )!.count;
    const unreadDelta = Number(!!unread) - Number(!!oldUnread);
    globalDelta(tx, 'unread', unreadDelta);
    globalsChanged ||= unreadDelta !== 0;
    if (unread)
      tx.run('INSERT OR REPLACE INTO navigation_view_unread_conversations VALUES(?,?)', [
        id,
        unread,
      ]);
    else tx.run('DELETE FROM navigation_view_unread_conversations WHERE conversation_id=?', [id]);
    const old = tx.get<{ reference_count: number; working: number }>(
      'SELECT reference_count,working FROM navigation_view_current_conversations WHERE conversation_id=?',
      [id],
    );
    const references = tx.get<{ count: number }>(
      "SELECT count(*) AS count FROM navigation_view_index WHERE conversation_id=? AND kind IN ('chief','ticket','manager')",
      [id],
    )!.count;
    const current = tx.get<{ working: number }>(
      "SELECT working FROM navigation_view_index WHERE kind='conversation' AND id=?",
      [id],
    );
    const working = Number(!!current?.working);
    const difference = (references ? working : 0) - (old?.working ?? 0);
    globalDelta(tx, 'running_conversations', difference);
    globalsChanged ||= difference !== 0;
    if (references)
      tx.run('INSERT OR REPLACE INTO navigation_view_current_conversations VALUES(?,?,?)', [
        id,
        references,
        working,
      ]);
    else tx.run('DELETE FROM navigation_view_current_conversations WHERE conversation_id=?', [id]);
  }
  tx.run('INSERT OR REPLACE INTO navigation_view_changes VALUES(?,?)', [
    continuity.revision,
    compact({
      keys: [...changed.values()].sort(
        ([ak, ai], [bk, bi]) => binaryCompare(ak, bk) || binaryCompare(ai, bi),
      ),
      sections: [...sections].sort(binaryCompare),
      globals: globalsChanged,
    }),
  ]);
  tx.run('DELETE FROM navigation_view_changes WHERE revision<?', [
    Math.max(0, continuity.revision - VIEW_CONFIG.retained_revisions),
  ]);
  tx.run('INSERT OR REPLACE INTO navigation_view_meta VALUES(1,1,?,?,?)', [
    continuity.epoch,
    continuity.revision,
    ORDERING_GENERATION,
  ]);
}
export function rebuildProjection(tx: TransactionSql): void {
  if (
    !prepared(tx) ||
    tx.get<{ schema_version: number }>('SELECT schema_version FROM navigation_meta')
      ?.schema_version !== SCHEMA_VERSION
  )
    return;
  tx.run('DELETE FROM navigation_view_ordered');
  for (const suffix of [
    'meta',
    'index',
    'memberships',
    'counts',
    'current_conversations',
    'unread_conversations',
    'globals',
    'changes',
  ])
    tx.run(`DELETE FROM navigation_view_${suffix}`);
  for (const name of ['running_conversations', 'out_claims', 'review', 'unread', 'settled'])
    tx.run('INSERT INTO navigation_view_globals VALUES(?,0)', [name]);
  const records = tx
    .all<{ kind: string; id: string; value: string }>(
      "SELECT kind,id,value FROM navigation_records WHERE kind!='totals' ORDER BY kind,id",
    )
    .map(
      (row) => ({ kind: row.kind, id: row.id, value: JSON.parse(row.value) }) as NavigationRecord,
    );
  updateProjection(tx, records, [], true);
}
