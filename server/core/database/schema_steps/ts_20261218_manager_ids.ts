import { ID_PREFIXES, newId } from '../../ids.ts';
import { is_json_record, JsonNumber, parse_numeric_json } from '../../http/numeric_json.ts';
import type { SchemaDataAccess, SchemaStepBody, SchemaTransaction } from './contracts.ts';

export const MANAGER_IDS_REVISION = 'ts_20261218_manager_ids';

const references = [
  ['tickets', 'manager_id'],
  ['measure_sources', 'responsible_manager_id'],
  ['measure_sources', 'active_script_author_id', 'active_script_author_kind'],
  ['conversation_history_catalog', 'owner_id', 'owner_kind'],
  ['api_operations', 'actor_id', 'actor_kind'],
  ['attention_approval_events', 'actor_id', 'actor_kind'],
  ['credential_requests', 'requester_id', 'requester_kind'],
  ['deploy_interruptions', 'owner_id', 'owner_kind'],
  ['executor_child_assignments', 'principal_id', 'principal_kind'],
  ['machine_runs', 'principal_id', 'principal_kind'],
  ['manual_measure_writes', 'actor_id', 'actor_kind'],
  ['needs', 'recipient_id', 'recipient_kind'],
  ['agent_message_acceptances', 'recipient_id', 'recipient_kind'],
  ['recipient_deliveries', 'recipient_id', 'recipient_kind'],
  ['recipient_lifecycles', 'recipient_id', 'recipient_kind'],
  ['owner_send_receipts', 'owner_id', 'owner_kind'],
] as const;

const notification_tables = [
  'notification_attention_state',
  'notification_attention_edges',
  'notification_deliveries',
  'notification_apns_deliveries',
] as const;

const structured = [
  ['tickets', 'ceiling_holder', 'field_approvals'],
  ['conversation_events', 'payload'],
  ['conversation_held_prompts', 'payload'],
  ['conversation_video_uploads', 'destination_json'],
  ['credential_requests', 'request_json'],
  ['recipient_deliveries', 'payload', 'outcome'],
  ['owner_send_receipts', 'response', 'pending_payload'],
  ['attention_approval_events', 'destination_json'],
  ['attention_gate_intervals', 'destination_json'],
  ['api_operations', 'command_json', 'receipt_json'],
  ['executor_synthetic_receipts', 'result_json'],
  ['machine_inbox_positions', 'result_json'],
  ['work_move_operations', 'operation_json'],
  ['notification_attention_edges', 'context_json'],
  ['notification_live_activities', 'last_cards_json', 'inventory_json'],
  ['notification_live_activity_events', 'inventory_json'],
  ['signal_publication_associations', 'value'],
] as const;

const link_documents = [
  ['managers', 'page'],
  ['chief_page', 'page'],
  ['tickets', 'field_values', 'pending_proposal'],
] as const;

const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";

function replaceable_id(id: string): string {
  return /^si_[a-z0-9]+$/.test(id) ? `m_${id.slice(3)}` : newId(ID_PREFIXES.manager);
}

function allocate_replacements(tx: SchemaTransaction, data: SchemaDataAccess) {
  const managers = data.all<{ id: string }>('SELECT id FROM managers ORDER BY id');
  const occupied = new Set(managers.map(({ id }) => id));
  const ids = new Map<string, string>();
  for (const { id } of managers) {
    // All historical IDs were path components. Refuse an inconsistent database before moving files.
    if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error('Invalid stored Manager ID');
    let replacement = replaceable_id(id);
    while (occupied.has(replacement)) replacement = newId(ID_PREFIXES.manager);
    occupied.add(replacement);
    ids.set(id, replacement);
    tx.run(`INSERT INTO manager_id_replacements VALUES(${quote(id)},${quote(replacement)})`);
  }
  return ids;
}

/** Rewrite known references, while leaving ordinary words and opaque provider data intact. */
function rewriters(ids: ReadonlyMap<string, string>, origin: string | null) {
  const id = (value: string) => ids.get(value) ?? value;
  const agent_keys = new Map(
    [...ids].map(([old, current]) => [`manager_${old}`, `manager_${current}`]),
  );
  const agent = (value: string) => agent_keys.get(value) ?? value;
  const key = (value: string) =>
    value.replace(
      /(^|:)(manager):([A-Za-z0-9_-]+)(?=:|$)/g,
      (_match, prefix, kind, owner) => `${prefix}${kind}:${id(owner)}`,
    );
  const tag = (value: string) =>
    value.replace(
      /^panels-(manager|agent)-(.+)$/,
      (_match, kind, owner) => `panels-${kind}-${kind === 'manager' ? id(owner) : agent(owner)}`,
    );
  const workspace = (value: string) =>
    value.replace(
      /(^|\/)files\/(?:sprint-items|managers)\/([A-Za-z0-9_-]+)(?=\/|$)/g,
      (match, prefix, owner) => (ids.has(owner) ? `${prefix}files/managers/${id(owner)}` : match),
    );
  const links = (value: string) => {
    // Match a complete URL prefix, so an unrelated origin's /files path stays intact.
    const relative = value.replace(
      /(^|[\s"'(<=>\[])((?:https?:\/\/[^/\s"'<>]+)?)(\/(?:files\/(?:sprint-items|managers)\/|#\/workspace\/(?:item|manager)\/))([A-Za-z0-9_-]+)(?=[/?#\s"')>\]]|$)/g,
      (match, before, host, path, owner) => {
        if ((host && host !== origin) || !ids.has(owner)) return match;
        const canonical = path.startsWith('/files/') ? '/files/managers/' : '/#/workspace/manager/';
        return `${before}${host}${canonical}${id(owner)}`;
      },
    );
    const workspace_links = relative.replace(
      /(^|[\s"'(<=>\[])#\/workspace\/(?:item|manager)\/([A-Za-z0-9_-]+)(?=[/?#\s"')>\]]|$)/g,
      (match, before, owner) =>
        ids.has(owner) ? `${before}#/workspace/manager/${id(owner)}` : match,
    );
    return workspace_links.replace(
      /(^|[\s"'(<=>\[])((?:https?:\/\/[^/\s"'<>]+)?)(\/?#\/preview\?)([^\s"')<>\]]+)/g,
      (match, before, host, route, query) => {
        if (host && host !== origin) return match;
        const params = new URLSearchParams(query);
        const source = params.get('source');
        if (source !== 'manager' && source !== 'sprint-item') return match;
        const owner = params.get(source === 'manager' ? 'manager' : 'item');
        if (owner === null || !ids.has(owner)) return match;
        params.set('source', 'manager');
        params.delete('item');
        params.set('manager', id(owner));
        return `${before}${host}${route}${params}`;
      },
    );
  };

  function json(text: string, rewrite_links: boolean): string {
    let changed = false;
    function replace(value: string, transform: (value: string) => string): string {
      const current = transform(value);
      if (current !== value) changed = true;
      return current;
    }
    function visit(value: unknown): unknown {
      if (value instanceof JsonNumber) return value.original_json();
      if (typeof value === 'string') return rewrite_links ? replace(value, links) : value;
      if (Array.isArray(value)) {
        if (value[0] === 'PLAN_MANAGER_ID' && typeof value[1] === 'string' && value.length === 2)
          return [value[0], replace(value[1], id)];
        return value.map(visit);
      }
      if (!is_json_record(value)) return value;
      const manager = value.kind === 'manager' || value.kind === 'sprint_item';
      return Object.fromEntries(
        Object.entries(value).map(([field, item]) => {
          if (typeof item !== 'string') return [field, visit(item)];
          if ((field === 'id' && manager) || field === 'manager_id')
            return [field, replace(item, id)];
          if (field.endsWith('_id') && value[field.slice(0, -3) + '_kind'] === 'manager')
            return [field, replace(item, id)];
          if (field === 'owner_id' && value.scope === 'manager') return [field, replace(item, id)];
          if (field === 'agent_key' || field === 'manager_agent_key')
            return [field, replace(item, agent)];
          if (field === 'workspace_folder') return [field, replace(item, workspace)];
          if (field === 'route' || field === 'href' || field === 'url')
            return [field, replace(item, links)];
          return [field, visit(item)];
        }),
      );
    }
    const value = visit(parse_numeric_json(text));
    return changed ? JSON.stringify(value) : text;
  }
  return { id, agent, key, tag, workspace, links, json };
}

export const manager_ids_step: SchemaStepBody = {
  revision: MANAGER_IDS_REVISION,
  apply(tx, data) {
    if (!data) throw new Error('Manager ID migration requires stopped database access');
    tx.run(`CREATE TABLE manager_id_replacements (
      legacy_id TEXT PRIMARY KEY NOT NULL,
      manager_id TEXT NOT NULL UNIQUE REFERENCES managers(id) ON DELETE CASCADE
    )`);
    const ids = allocate_replacements(tx, data);
    if (ids.size === 0) return;
    const origin =
      data.all<{ server_url: string | null }>('SELECT server_url FROM server_link')[0]
        ?.server_url ?? null;
    const rewrite = rewriters(ids, origin);
    const candidates = ['si_', ...[...ids.keys()].filter((id) => !id.startsWith('si_'))];
    const contains = (column: string) =>
      candidates.map((candidate) => `instr(${column},${quote(candidate)})>0`).join(' OR ');
    const text = (table: string, field: string, scalar: string) =>
      tx.run(`UPDATE ${table} SET ${field}=${scalar}(${field}) WHERE ${contains(field)}`);
    const json = (table: string, field: string, scalar = 'manager_reference_json') =>
      tx.run(`UPDATE ${table} SET ${field}=${scalar}(${field})
        WHERE (${contains(field)}) AND json_valid(${field})`);
    const direct = (table: string, field: string, kind?: string) =>
      tx.run(`UPDATE ${table} SET ${field}=manager_replacement(${field})
        WHERE ${field} IN (SELECT legacy_id FROM manager_id_replacements)${kind ? ` AND ${kind}='manager'` : ''}`);

    data.text_function('manager_replacement', rewrite.id);
    data.text_function('manager_agent_replacement', rewrite.agent);
    data.text_function('manager_key_replacement', rewrite.key);
    data.text_function('manager_tag_replacement', rewrite.tag);
    data.text_function('manager_link_replacement', rewrite.links);
    data.text_function('manager_reference_json', (value) => rewrite.json(value, false));
    data.text_function('manager_document_json', (value) => rewrite.json(value, true));
    data.text_function('manager_workspace_replacement', rewrite.workspace);

    for (const [table, field, kind] of references) direct(table, field, kind);
    for (const table of notification_tables) {
      direct(table, 'subject_id', 'subject_kind');
      tx.run(`UPDATE ${table} SET subject_id=manager_agent_replacement(subject_id)
        WHERE subject_kind='agent' AND (${contains('subject_id')})`);
    }
    for (const table of ['agents', 'agent_reset_ownership'])
      text(table, 'agent_key', 'manager_agent_replacement');

    text('needs', 'need_key', 'manager_key_replacement');
    tx.run(`UPDATE resource_source_versions SET source_id=manager_replacement(source_id)
      WHERE source_kind='workspace-manager' AND source_id IN (SELECT legacy_id FROM manager_id_replacements)`);
    direct('managers', 'id');
    json('conversations', 'identity_environment_variables');
    text('conversations', 'workspace_folder', 'manager_workspace_replacement');

    for (const [table, ...fields] of structured) for (const field of fields) json(table, field);
    // The held payload stores its encoded event as JSON text inside the outer JSON.
    tx.run(`UPDATE conversation_held_prompts SET payload=json_set(payload,'$.canonical',
      manager_reference_json(json_extract(payload,'$.canonical')))
      WHERE (${contains('payload')}) AND json_valid(json_extract(payload,'$.canonical'))`);
    // Keep the accepted request envelope byte-for-byte equivalent for replay.
    for (const field of ['source', 'recipient'])
      tx.run(`UPDATE agent_message_acceptances SET record_json=json_set(record_json,'$.${field}',
        json(manager_reference_json(json_extract(record_json,'$.${field}'))))
        WHERE json_extract(record_json,'$.${field}.kind')='manager'
        AND json_extract(record_json,'$.${field}.id') IN (SELECT legacy_id FROM manager_id_replacements)`);
    tx.run(`UPDATE agent_message_acceptances
      SET record_json=json_set(record_json,'$.receipt',
        json(manager_reference_json(json_extract(record_json,'$.receipt'))))
      WHERE json_type(record_json,'$.receipt')='object' AND (${contains('record_json')})`);
    for (const [table, ...fields] of link_documents)
      for (const field of fields) json(table, field, 'manager_document_json');
    text('managers', 'goal', 'manager_link_replacement');
    text('tickets', 'guidance', 'manager_link_replacement');
    for (const table of ['notification_deliveries', 'notification_apns_deliveries']) {
      text(table, 'route', 'manager_link_replacement');
      text(table, 'tag', 'manager_tag_replacement');
    }
    text('ticket_artifact_links', 'href', 'manager_link_replacement');
    text('ticket_artifact_links', 'target', 'manager_link_replacement');

    // The navigation owner rebuilds all keys and rotates the client epoch at startup.
    tx.run('DELETE FROM navigation_derivation');
  },
};
