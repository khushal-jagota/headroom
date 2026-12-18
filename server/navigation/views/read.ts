/** Bounded closures over the shared navigation projection. */
import { canonical_principal } from '../../agent_identity/data.ts';
import { conversation_machine_id } from '../../machines/conversation_machine.ts';
import { redacted_failure_text } from '../../conversation/logic/backend_events.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import type {
  Continuity,
  NavigationRecord,
  ViewContent,
  ViewCounts,
  ViewRecord,
  ViewRequest,
  ViewWindow,
  ViewWindowRequest,
} from '../../../web/src/lib/navigation/contracts.ts';
import { coverage } from '../data/registry.ts';
import { SCHEMA_VERSION } from '../contracts.ts';
import { compact, digest, ORDERING_GENERATION } from '../logic/json.ts';
import { NavigationUnavailable } from '../logic/errors.ts';
import { windowKey } from '../logic/view.ts';
import { VIEW_CONFIG } from './configuration.ts';
import type { Key, WindowPosition, WorkingTask, WorkingAgents } from './contracts.ts';
import { project, ticket_presentation } from './logic.ts';
import { binaryCompare } from './ordering.ts';
import { orderedRows } from './ordered.ts';
import type { OrderedRows } from './ordered.ts';
import { parentManagerSettled, record } from './review.ts';
const identity = (key: Key): string => compact(key);
function sortPairs(left: Key, right: Key): number {
  return binaryCompare(left[0], right[0]) || binaryCompare(left[1], right[1]);
}
export function continuity(sql: ReadSql): Continuity {
  const source = coverage(sql);
  const meta = sql.get<{
    projection_version: number;
    epoch: string;
    revision: number;
    ordering_generation: string;
  }>('SELECT projection_version,epoch,revision,ordering_generation FROM navigation_view_meta');
  if (
    source.schema_version !== SCHEMA_VERSION ||
    !meta ||
    meta.projection_version !== 1 ||
    meta.epoch !== source.epoch ||
    String(meta.revision) !== source.revision ||
    meta.ordering_generation !== ORDERING_GENERATION ||
    sql.get('SELECT 1 FROM navigation_dirty LIMIT 1')
  )
    throw new NavigationUnavailable('scoped navigation projection is not activated');
  return source;
}
function anchor(binding: string, row: WindowPosition): string {
  const values = [row[0], row[1].toString('hex'), row[2].toString('hex'), row[3], row[4]];
  return Buffer.from(compact([binding, values]))
    .toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_');
}
class StaleViewAnchor extends Error {}
function decode(binding: string, value: string): WindowPosition {
  try {
    if (!/^[A-Za-z0-9_-]*={0,2}$/.test(value) || value.length % 4 !== 0) throw new Error();
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (
      !Array.isArray(parsed) ||
      parsed.length !== 2 ||
      typeof parsed[0] !== 'string' ||
      !Array.isArray(parsed[1])
    )
      throw new Error();
    const row: unknown[] = parsed[1];
    if (
      row.length !== 5 ||
      !Number.isInteger(row[0]) ||
      row.slice(1).some((value) => typeof value !== 'string')
    )
      throw new Error();
    const hex = [row[1] as string, row[2] as string];
    if (hex.some((text) => !/^(?:[a-f0-9]{2})*$/.test(text))) throw new Error();
    const result: WindowPosition = [
      row[0] as number,
      Buffer.from(hex[0], 'hex'),
      Buffer.from(hex[1], 'hex'),
      row[3] as string,
      row[4] as string,
    ];
    if (anchor(parsed[0], result) !== value) throw new Error();
    if (parsed[0] !== binding) throw new StaleViewAnchor();
    return result;
  } catch (error) {
    if (error instanceof StaleViewAnchor) throw error;
    throw new Error('invalid navigation anchor');
  }
}
interface PendingWindow {
  window: ViewWindowRequest;
  key: string;
  binding: string;
  total: number;
  backward: boolean;
  order: OrderedRows | null;
  rows: WindowPosition[];
  accepted: WindowPosition[];
}
export function readContent(sql: ReadSql, value: ViewRequest): [Continuity, ViewContent] {
  const sourceCoverage = continuity(sql);
  const records = new Map<string, ViewRecord>();
  const keys = new Map<string, Key>();
  let used = 0;
  const recordBytes =
    VIEW_CONFIG.maximum_bytes - Math.min(128 * 1024, Math.floor(VIEW_CONFIG.maximum_bytes / 4));
  function closure(key: Key, settledOnly: boolean): Map<string, ViewRecord> {
    const pending: { key: Key; full: boolean }[] = [{ key, full: !settledOnly }];
    const found = new Map<string, ViewRecord>();
    while (pending.length) {
      const { key: item, full } = pending.pop()!;
      const encoded = identity(item);
      const existing = found.get(encoded) ?? records.get(encoded);
      if (
        existing !== undefined &&
        (item[0] !== 'manager' || !full || 'recap_reference' in existing.value)
      )
        continue;
      const raw = record(sql, item);
      if (raw === null) throw new NavigationUnavailable('navigation view dependency is absent');
      const row = project({ kind: item[0], id: item[1], value: raw } as NavigationRecord, !full);
      // A Ticket goes out with what the server decides about it, from the conversation record
      // this same read sends beside it.
      if (item[0] === 'ticket')
        Object.assign(
          row.value,
          ticket_presentation(
            raw,
            raw.conversation_id
              ? (record(sql, ['conversation', raw.conversation_id])?.attention?.current ?? null)
              : null,
            parentManagerSettled(sql, raw),
          ),
        );
      found.set(encoded, row);
      keys.set(encoded, item);
      if (['ticket', 'manager', 'chief'].includes(item[0])) {
        if (raw.conversation_id)
          pending.push({ key: ['conversation', raw.conversation_id], full: true });
        if (raw.project_id && (item[0] !== 'manager' || full))
          pending.push({ key: ['project', raw.project_id], full: true });
        if (item[0] === 'ticket')
          pending.push({
            key: raw.manager_kind === 'chief' ? ['chief', 'chief'] : ['manager', raw.manager_id],
            full: true,
          });
      } else if (item[0] === 'address') {
        pending.push(
          { key: [raw.owner_kind, raw.owner_id], full: true },
          { key: ['conversation', raw.conversation_id], full: true },
        );
      }
    }
    return found;
  }
  function admit(key: Key, required = false, settledOnly = false): boolean {
    const additional = closure(key, settledOnly);
    let size = 0,
      newKeys = 0;
    for (const [key, row] of additional) {
      const old = records.get(key);
      size += Buffer.byteLength(compact(row)) - (old ? Buffer.byteLength(compact(old)) : 0);
      if (!old) newKeys++;
    }
    if (records.size + newKeys > VIEW_CONFIG.maximum_records || used + size > recordBytes) {
      if (required)
        throw new NavigationUnavailable('selected navigation content exceeds its budget');
      return false;
    }
    for (const [key, row] of additional) records.set(key, row);
    used += size;
    return true;
  }
  admit(['chief', 'chief'], true);
  const selected = value.selected;
  const selectedExists =
    !!selected &&
    !!sql.get('SELECT 1 FROM navigation_view_index WHERE kind=? AND id=?', [
      selected.kind,
      selected.id,
    ]);
  if (selected && selectedExists) admit([selected.kind, selected.id], true);
  if (value.selected_conversation_id && (!selected || selectedExists)) {
    if (!selected) throw new Error('old conversation requires its selected owner');
    const address = sql.get<{ id: string }>(
      "SELECT id FROM navigation_view_index WHERE conversation_id=? AND owner_kind=? AND owner_id=? AND kind='address' ORDER BY id LIMIT 1",
      [value.selected_conversation_id, selected.kind, selected.id],
    );
    if (!address)
      throw new NavigationUnavailable('selected conversation is not addressed to this owner');
    admit(['address', address.id], true);
  }
  const pendingWindows: PendingWindow[] = [];
  for (let window of value.windows) {
    const key = windowKey(window);
    const binding = digest([
      key,
      'current',
      value.locale,
      ORDERING_GENERATION,
      sourceCoverage.epoch,
      null,
    ]);
    let boundary: WindowPosition | null;
    try {
      boundary = window.anchor === null ? null : decode(binding, window.anchor);
    } catch (error) {
      if (!(error instanceof StaleViewAnchor)) throw error;
      window = { ...window, anchor: null, direction: 'after' };
      boundary = null;
    }
    const total =
      sql.get<{ value: number }>(
        'SELECT value FROM navigation_view_counts WHERE section_key=? AND profile=? AND locale=?',
        [key, 'current', value.locale],
      )?.value ?? 0;
    let backward = window.direction === 'before';
    const order =
      window.limit && total ? orderedRows(sql, [key, 'current', value.locale], total) : null;
    function pageRows(start: number): WindowPosition[] {
      const result: WindowPosition[] = [];
      if (!order) return result;
      for (let step = 0; step < window.limit; step++) {
        const index = backward ? start - step : start + step;
        if (index < 0 || index >= total) break;
        result.push(order.row(index));
      }
      return result;
    }
    const start =
      boundary === null
        ? backward
          ? total - 1
          : 0
        : order === null
          ? 0
          : backward
            ? order.seek(boundary, false) - 1
            : order.seek(boundary, true);
    let rows = pageRows(start);
    if (!rows.length && total && window.limit && boundary !== null) {
      backward = !backward;
      rows = pageRows(backward ? total - 1 : 0);
      window = { ...window, anchor: null, direction: backward ? 'before' : 'after' };
    }
    pendingWindows.push({ window, key, binding, total, backward, order, rows, accepted: [] });
  }
  function admitMember(item: PendingWindow, row: WindowPosition): boolean {
    return admit([row[3], row[4]], false, item.window.section === 'settled');
  }
  // Give each window one closure before any window consumes its remaining page budget.
  for (const item of pendingWindows)
    for (const row of item.rows.slice(0, 1)) if (admitMember(item, row)) item.accepted.push(row);
  for (let position = 1; position < VIEW_CONFIG.maximum_window_rows; position++)
    for (const item of pendingWindows) {
      if (
        position < item.rows.length &&
        item.accepted.length === position &&
        admitMember(item, item.rows[position])
      )
        item.accepted.push(item.rows[position]);
    }
  const windows: ViewWindow[] = pendingWindows.map((item) => {
    const { window, key, binding, backward, total, accepted, order } = item;
    if (backward) accepted.reverse();
    function continuation(row: WindowPosition, direction: '<' | '>'): string | null {
      const index = order!.index(row);
      const exists = direction === '<' ? index > 0 : index + 1 < total;
      return exists ? anchor(binding, row) : null;
    }
    return {
      forward_overlap:
        accepted.length > 1 && continuation(accepted.at(-1)!, '>')
          ? continuation(accepted[Math.max(0, Math.floor(accepted.length / 2) - 1)], '>')
          : null,
      backward_overlap:
        accepted.length > 1 && continuation(accepted[0], '<')
          ? continuation(accepted[Math.floor(accepted.length / 2)], '<')
          : null,
      window_id: digest(key),
      request: window,
      members: accepted.map((row) => ({
        kind: row[3],
        id: row[4],
      })) as ViewWindow['members'],
      total,
      previous: accepted.length ? continuation(accepted[0], '<') : null,
      next: accepted.length ? continuation(accepted.at(-1)!, '>') : null,
    };
  });
  const globals = Object.fromEntries(
    sql
      .all<{ name: string; value: number }>(
        'SELECT name,value FROM navigation_view_globals ORDER BY name',
      )
      .map((row) => [row.name, row.value]),
  );
  if (
    compact(Object.keys(globals).sort()) !==
    compact(['running_conversations', 'out_claims', 'review', 'unread', 'settled'].sort())
  )
    throw new NavigationUnavailable('navigation aggregates are incomplete');
  const content: ViewContent = {
    records: [...records]
      .sort(([left], [right]) => sortPairs(keys.get(left)!, keys.get(right)!))
      .map(([, row]) => row),
    windows,
    counts: globals as unknown as ViewCounts,
  };
  if (Buffer.byteLength(compact(content)) > VIEW_CONFIG.maximum_bytes)
    throw new NavigationUnavailable('navigation content and metadata exceed the view budget');
  return [sourceCoverage, content];
}

// A start event gives the task's age. There are no per-task progress events.
function workingTasks(sql: ReadSql, conversation_id: string): WorkingTask[] {
  return sql
    .all<WorkingTask>(
      `
    SELECT b.task_description, (
      SELECT e.created_at FROM conversation_events e
      WHERE e.conversation_id=b.conversation_id AND e.kind='background_task_started'
        AND json_extract(e.payload,'$.task_id')=b.task_id
      ORDER BY e.sequence DESC LIMIT 1
    ) AS started_at
    FROM conversation_background_tasks b WHERE b.conversation_id=? ORDER BY b.rowid`,
      [conversation_id],
    )
    .map((task) => ({ ...task, task_description: redacted_failure_text(task.task_description) }));
}

export function workingAgents(sql: ReadSql): WorkingAgents {
  continuity(sql);
  const count = sql.get<{ value: number }>(
    "SELECT value FROM navigation_view_globals WHERE name='running_conversations'",
  );
  if (!count) throw new NavigationUnavailable('working count is unavailable');
  // One row per conversation, including when several owners point to it.
  const current = sql.all<{ conversation_id: string }>(
    'SELECT conversation_id FROM navigation_view_current_conversations WHERE working=1 ORDER BY conversation_id',
  );
  const agents = current.map(({ conversation_id }) => {
    const principal = canonical_principal(sql, conversation_id);
    const owner =
      principal && principal.kind !== 'owner' && principal.kind !== 'unidentified'
        ? { kind: principal.kind, id: principal.id }
        : null;
    const source = owner && record(sql, [owner.kind, owner.id]);
    const title = (owner?.kind === 'chief' ? source?.label : source?.title) ?? null;
    const conversation = record(sql, ['conversation', conversation_id]);
    const activity = conversation?.attention?.current?.activity ?? null;
    const machine_id = conversation_machine_id(sql, conversation_id);
    const machine_name =
      sql.get<{ name: string }>('SELECT name FROM machines WHERE machine_id=?', [machine_id])
        ?.name ?? null;
    const missing = [];
    if (!owner) missing.push('owner');
    else if (title === null) missing.push('title');
    if (activity === null) missing.push('activity');
    if (machine_name === null) missing.push('machine');
    const background_tasks = workingTasks(sql, conversation_id);
    return {
      conversation_id,
      kind: owner?.kind ?? null,
      id: owner?.id ?? null,
      title,
      activity,
      machine_id,
      machine_name,
      reason: missing.length ? `Missing ${missing.join(', ')}` : null,
      background_task_count: background_tasks.length,
      background_tasks,
    };
  });
  return { running_conversations: count.value, agents };
}
