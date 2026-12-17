import type { Database } from './core/database/contracts.ts';
import type { ConversationAttention } from './conversation/contracts.ts';
import type { ReadSql } from './core/database/contracts.ts';
import { published_attention } from './conversation/publication/persistence.ts';
import { idle_attention } from './conversation/publication/idle.ts';
import { supervisor_agent_state } from './tickets/logic/status_presentation.ts';
import { readDurableFactsFor } from './conversation/publication/durable.ts';
import { pendingCredentialConversations } from './conversation/publication/coordinator.ts';
import {
  ticket_presentation,
  ticketIsTerminal,
  type TicketPresentation,
} from './navigation/views/logic.ts';
import { TICKET_NEEDS, type TicketNeed } from './tickets/contracts.ts';
type Attention = ConversationAttention;
/** Each conversation's published attention. A conversation with none yet reads as idle. */
function attention_for(
  sql: ReadSql,
  ids: ReadonlySet<string>,
  pending_keys: ReadonlySet<string>,
): Map<string, Attention> {
  const published = published_attention(sql, ids);
  const result = new Map<string, Attention>(published);
  for (const { conversation_id, durable } of readDurableFactsFor(
    sql,
    [...ids].filter((id) => !published.has(id)),
  ))
    result.set(conversation_id, {
      ...idle_attention(durable),
      awaiting_answer: pending_keys.has(conversation_id),
    });
  return result;
}
function empty_attention(): Omit<TicketPresentation, 'group' | 'needs'> {
  return {
    awaiting_reply: false,
    awaiting_answer: false,
    awaiting_approval: false,
    awaiting_agent_approval: false,
    assigned: false,
    agent_state: 'idle',
  };
}
/** Done and backlogged Tickets wait on no one, so their need never reads a conversation. */
function settled(record: Record<string, unknown>): boolean {
  return !('integrity_error' in record) && (!!record.is_backlogged || ticketIsTerminal(record));
}
function count_needs(needs: TicketNeed[]): Partial<Record<TicketNeed, number>> {
  const counts: Partial<Record<TicketNeed, number>> = {};
  for (const need of TICKET_NEEDS) {
    const count = needs.filter((value) => value === need).length;
    if (count) counts[need] = count;
  }
  return counts;
}
export async function add_work_attention(
  database: Database,
  tickets: Record<string, unknown>[] = [],
  managers: Record<string, unknown>[] = [],
): Promise<void> {
  database.read((sql) => apply_work_attention(sql, tickets, managers));
}
/** `add_work_attention` inside a read that is already open. */
export function apply_work_attention(
  sql: ReadSql,
  tickets: Record<string, unknown>[] = [],
  managers: Record<string, unknown>[] = [],
): void {
  const manager_ids = new Set(managers.map((row) => String(row.id)));
  const requested = new Set(tickets.map((row) => String(row.id)));
  const ticket_ids = new Set(requested);
  const { records, children, links, conversations } = (() => {
    const children = new Map<string, string[]>([...manager_ids].map((id) => [id, []]));
    const links = new Map<string, string>();
    if (manager_ids.size) {
      const ids = [...manager_ids].sort();
      const placeholders = ids.map(() => '?').join(',');
      for (const row of sql.all<{ id: string; manager_id: string }>(
        `SELECT id, manager_id FROM tickets WHERE manager_id IN (${placeholders})`,
        ids,
      )) {
        children.get(row.manager_id)!.push(row.id);
        ticket_ids.add(row.id);
      }
      for (const row of sql.all<{ id: string; conversation_id: string | null }>(
        'SELECT m.id, a.conversation_id FROM managers m LEFT JOIN agents a ' +
          "ON a.agent_key='manager_'||m.id " +
          `WHERE m.id IN (${placeholders})`,
        ids,
      )) {
        if (row.conversation_id !== null) links.set(row.id, row.conversation_id);
      }
    }
    const records = new Map<string, Record<string, unknown>>();
    if (ticket_ids.size) {
      const ids = [...ticket_ids].sort();
      for (const row of sql.all<{ id: string; value: string; parent_settled: number | null }>(
        'SELECT n.id,n.value,m.settled AS parent_settled FROM navigation_records n ' +
          "LEFT JOIN managers m ON m.id=json_extract(n.value,'$.manager_id') WHERE n.kind='ticket' AND n.id IN (" +
          ids.map(() => '?').join(',') +
          ')',
        ids,
      ))
        records.set(row.id, { ...JSON.parse(row.value), parent_settled: row.parent_settled });
    }
    const conversation_ids = new Set(links.values());
    // A requested row still shows its conversation's signal. A child counted only for its
    // Manager's needs reads no conversation when it is done or backlogged.
    for (const [id, row] of records) {
      if (typeof row.conversation_id === 'string' && (requested.has(id) || !settled(row)))
        conversation_ids.add(row.conversation_id);
    }
    return {
      records,
      children,
      links,
      conversations: attention_for(
        sql,
        conversation_ids,
        pendingCredentialConversations(sql, conversation_ids),
      ),
    };
  })();
  const attention = new Map<string, TicketPresentation>();
  for (const [id, stored] of records) {
    const c = conversations.get(String(stored.conversation_id));
    attention.set(id, ticket_presentation(stored, c ?? null, !!stored.parent_settled));
  }
  for (const row of tickets) {
    const id = String(row.id);
    const stored = records.get(id);
    const c = conversations.get(String(stored?.conversation_id));
    Object.assign(row, attention.get(id) ?? ticket_presentation(row, null), {
      conversation_signal: c?.signal ?? { working: false, message_for_owner: false },
      conversation_activity: c?.activity ?? 'idle',
      worker_setup: stored?.worker_setup ?? null,
    });
    if (!('ceiling_holder' in row)) row.ceiling_holder = stored?.ceiling_holder ?? null;
    if (!('blocked' in row)) row.blocked = !!stored?.blocked;
  }
  for (const row of managers) {
    const id = String(row.id);
    const own = conversations.get(links.get(id) ?? '');
    const signal = own?.signal ?? { working: false, message_for_owner: false };
    Object.assign(row, {
      conversation_signal: signal,
      conversation_activity: own?.activity ?? 'idle',
      ...empty_attention(),
      awaiting_reply: signal.message_for_owner,
      awaiting_answer: own?.awaiting_answer ?? false,
      agent_state: supervisor_agent_state(own?.activity ?? 'idle'),
      ticket_needs: count_needs(
        (children.get(id) ?? []).flatMap((child) => {
          const need = attention.get(child)?.needs;
          return need ? [need] : [];
        }),
      ),
    });
  }
}
