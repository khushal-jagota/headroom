/** Public Ticket reads. All queries share the caller's read snapshot. */
import type { ReadSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { TICKET_PROJECT_ID } from './data/project.ts';
import { TICKET_NEEDS } from './contracts.ts';
import type {
  LegacyTicketListFilters,
  Ticket,
  TicketListFilters,
  TicketNeed,
} from './contracts.ts';
import { settled_ticket_group } from './logic/status_presentation.ts';
import * as data from './data/index.ts';
import { blocker_summary } from './data/blocks.ts';
import { current_send_back } from './data/step_attempts.ts';
import { workflow_manifest } from '../worker_types/registry.ts';
import { checkPage, pageFacts } from '../list_reads/logic/index.ts';
import type { ListPageRequest } from '../list_reads/contracts.ts';
export type Json = Record<string, unknown>;

export function broken_ticket(sql: ReadSql, id: string): Json | null {
  const row = sql.get<Record<string, unknown>>(
    `SELECT t.*, ${TICKET_PROJECT_ID} AS effective_project_id, p.name AS project_name, m.title AS manager_title
     FROM tickets t LEFT JOIN managers m ON m.id=t.manager_id
     LEFT JOIN projects p ON p.id=${TICKET_PROJECT_ID} WHERE t.id=?`,
    [id],
  );
  if (!row?.integrity_error_reason) return null;
  const structural = new Set([
    'PlannerError: unknown worker type (worker_type)',
    'PlannerError: stage outside the linear order (stage)',
    "PlannerError: ceiling outside the type's range (ceiling)",
    'PlannerError: ceiling holder does not exist (ceiling_holder)',
    'PlannerError: a Ticket cannot hold its own ceiling (ceiling_holder)',
    'PlannerError: corrupt ticket field state (fields or proposal)',
    'PlannerError: invalid stored Ticket structure',
    'JSONDecodeError: malformed stored JSON',
    'KeyError: missing stored Ticket member',
    'TypeError: invalid stored Ticket member type',
    'ValueError: invalid stored Ticket member value',
  ]);
  const reason = structural.has(String(row.integrity_error_reason))
    ? row.integrity_error_reason
    : 'TicketIntegrityError: structural fault reason unavailable';
  return {
    id: row.id,
    machine_id: row.machine_id,
    title: row.title,
    worker_type: row.worker_type,
    stage: row.stage,
    ticket_status: 'errored',
    integrity_error: { reason },
    recap: row.recap,
    recap_updated_at: row.recap_updated_at,
    recap_stage_changed: Boolean(row.recap_stage_changed),
    conversation_id: row.conversation_id,
    manager_id: row.manager_id,
    manager_kind: row.manager_kind,
    manager_title: row.manager_title,
    project_id: row.effective_project_id,
    project: row.project_name,
    is_backlogged: Boolean(row.is_backlogged),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
export function blocker_summary_json(summary: ReturnType<typeof blocker_summary>): Json {
  return {
    blocked_by: summary.blocked_by
      .filter((r) => r.active)
      .map((r) => ({ ticket_id: r.ticket_id, title: r.title, stage: r.stage, href: r.href })),
  };
}
export function ticket_json(ticket: Ticket, _now = 0): Json {
  return {
    is_backlogged: ticket.is_backlogged,
    id: ticket.id,
    title: ticket.title,
    worker_type: ticket.worker_type,
    workflow: workflow_manifest(
      ticket.workflow,
      ticket.worker_type,
      ticket.workflow.specialist_skill,
    ),
    locale: ticket.locale,
    machine_id: ticket.machine_id,
    employee_backend: ticket.employee_backend,
    employee_launch_model: ticket.employee_launch_model,
    employee_launch_reasoning_effort: ticket.employee_launch_reasoning_effort,
    stage: ticket.stage,
    deadline: ticket.deadline,
    starting_branch: ticket.starting_branch,
    project_id: ticket.project_id,
    project: ticket.project_name,
    manager_id: ticket.manager_id,
    manager: {
      kind: ticket.manager_kind,
      id: ticket.manager_kind === 'manager' ? ticket.manager_id : 'chief',
    },
    manager_title: ticket.manager_title,
    recap: ticket.recap,
    recap_updated_at: ticket.recap_updated_at,
    recap_stage_changed: ticket.recap_stage_changed,
    ceiling: ticket.ceiling,
    ceiling_holder: ticket.ceiling_holder,
    ticket_status: ticket.ticket_status,
    ...(ticket.step_attempt?.error_reason
      ? { worker_error_reason: ticket.step_attempt.error_reason }
      : {}),
    conversation_id: ticket.conversation_id,
    field_values: { ...ticket.field_values },
    field_approvals: ticket.field_approvals,
    pending_proposal:
      ticket.pending_proposal === null
        ? null
        : { ...ticket.pending_proposal, proposal_id: ticket.proposal_id },
    created_at: ticket.created_at,
    updated_at: ticket.updated_at,
  };
}
export function ticket_creation_json(sql: ReadSql, ticket: Ticket, now: number): Json {
  const holder = ticket.ceiling_holder;
  const recipient =
    holder.kind === 'chief'
      ? 'Chief'
      : holder.kind === 'manager'
        ? `the manager ${sql.get<{ title: string }>('SELECT title FROM managers WHERE id=?', [holder.id])!.title}`
        : 'the owner';
  const stages = ticket.workflow.stages.filter((s) => !s.is_terminal),
    current = ticket.workflow.stages.findIndex((s) => s.id === ticket.stage),
    cap = ticket.workflow.stages.findIndex((s) => s.id === ticket.ceiling);
  const remaining = stages.filter((s) => ticket.workflow.stages.indexOf(s) >= current);
  const automatic = remaining.filter((s) => ticket.workflow.stages.indexOf(s) < cap),
    autonomous = automatic.filter((s) => s.ownership_mode === 'worker'),
    user = automatic.filter((s) => s.ownership_mode === 'user');
  const review = remaining.find((s) => !automatic.includes(s));
  const parts: string[] = [];
  if (!review) parts.push('Nothing in this grant ever parks for review.');
  parts.push(
    autonomous.length
      ? 'Runs unsupervised: ' + autonomous.map((s) => s.label).join(', ') + '.'
      : 'Nothing runs unsupervised.',
  );
  if (user.length)
    parts.push(
      'Paired stages with automatic proposal acceptance: ' +
        user.map((s) => s.label).join(', ') +
        '.',
    );
  if (review) {
    parts.push(`First parks for review at ${review.label}, with ${recipient}.`);
    if (review.ownership_mode === 'user') parts.push(`${review.label} is a Paired stage.`);
  }
  return { ...ticket_json(ticket, now), supervision_receipt: parts.join(' ') };
}
export function ticket_detail(sql: ReadSql, id: string, now: number): Json {
  const broken = broken_ticket(sql, id);
  if (broken) return broken;
  const ticket = data.read_ticket(sql, id),
    summary = blocker_summary(sql, id);
  const result = {
    ...ticket_json(ticket, now),
    send_back: current_send_back(sql, ticket),
    record_sha256: data.ticket_record_sha256(sql, id),
    blocked: summary.blocked,
    employee_configuration_editable: data.employee_configuration_editable(ticket),
    conversation_history: sql.all<{ conversation_id: string; created_at: number }>(
      'SELECT tc.conversation_id,c.created_at FROM ticket_conversations tc JOIN conversations c ON c.conversation_id=tc.conversation_id WHERE tc.ticket_id=? ORDER BY c.created_at,tc.conversation_id',
      [id],
    ),
  };
  return summary.blocked ? { ...result, blocker_summary: blocker_summary_json(summary) } : result;
}
export function list_tickets(
  sql: ReadSql,
  now: number,
  stage: string | null,
  project_id: string | null,
  manager_id: string | null,
): Json[] {
  const clauses: string[] = [],
    params: string[] = [];
  if (stage !== null) {
    clauses.push('t.stage=?');
    params.push(stage);
  }
  if (project_id !== null) {
    clauses.push(`${TICKET_PROJECT_ID}=?`);
    params.push(project_id);
  }
  if (manager_id !== null) {
    clauses.push('t.manager_id=?');
    params.push(manager_id);
  }
  return sql
    .all<{ id: string }>(
      'SELECT t.id FROM tickets t LEFT JOIN managers m ON m.id=t.manager_id' +
        (clauses.length ? ' WHERE ' + clauses.join(' AND ') : '') +
        ' ORDER BY t.done_at IS NOT NULL,t.done_at DESC,t.created_at,t.id',
      params,
    )
    .map((r) => broken_ticket(sql, r.id) ?? ticket_json(data.read_ticket(sql, r.id), now));
}
interface SummaryRecord {
  done_at: number | null;
  id: string;
  value: string;
  project_name: string | null;
  manager_title: string | null;
  recap: string;
  field_values: string;
  pending_proposal: string | null;
}
function summary_records(sql: ReadSql, search: string | null): SummaryRecord[] {
  // Only a text search needs the bodies. The navigation record already carries the recap.
  const text = search ? ',t.recap,t.field_values,t.pending_proposal' : '';
  return sql.all<SummaryRecord>(
    `SELECT r.id,r.value,t.done_at,p.name AS project_name,m.title AS manager_title${text} FROM navigation_records r LEFT JOIN managers m ON m.id=json_extract(r.value,'$.manager_id') LEFT JOIN projects p ON p.id=json_extract(r.value,'$.project_id') JOIN tickets t ON t.id=r.id WHERE r.kind='ticket' ORDER BY t.done_at IS NOT NULL,t.done_at DESC,json_extract(r.value,'$.created_at'),r.id`,
  );
}
function summary_row(row: SummaryRecord, v: Json): Json {
  return {
    is_backlogged: Boolean(v.is_backlogged),
    id: row.id,
    title: v.title,
    locale: v.locale,
    machine_id: v.machine_id,
    worker_type: v.worker_type,
    stage: v.stage,
    ticket_status: v.ticket_status,
    project_id: v.project_id,
    project: row.project_name,
    manager_id: v.manager_id,
    manager: { kind: v.manager_kind, id: v.manager_id ?? 'chief' },
    manager_title: row.manager_title,
    recap: v.recap,
    recap_preview: v.recap_preview,
    recap_updated_at: v.recap_updated_at,
    recap_stage_changed: Boolean(v.recap_stage_changed),
  };
}
function in_manager(filters: { manager: LegacyTicketListFilters['manager'] }, v: Json): boolean {
  return (
    !filters.manager ||
    (v.manager_kind === filters.manager.kind &&
      (filters.manager.kind !== 'manager' || v.manager_id === filters.manager.id))
  );
}
/**
 * The list read as it was before need words, for a request that names no `scope` and no `needs`.
 * Its callers are the installed iPhone app and older `panels` CLIs, which send the flags.
 */
export function list_ticket_summaries_by_flags(
  sql: ReadSql,
  page: ListPageRequest,
  filters: LegacyTicketListFilters,
  project_id: string | null,
  manager_id: string | null,
): { tickets: Json[]; page: ReturnType<typeof pageFacts> } {
  checkPage(page);
  const matches: Json[] = [];
  for (const row of summary_records(sql, filters.search)) {
    const v = JSON.parse(row.value) as Json;
    if (!in_manager(filters, v)) continue;
    if (
      (project_id !== null && v.project_id !== project_id) ||
      (manager_id !== null && v.manager_id !== manager_id)
    )
      continue;
    const status = String(v.ticket_status);
    if (
      (filters.ticket_statuses.length && !filters.ticket_statuses.includes(status)) ||
      filters.excluded_ticket_statuses.includes(status)
    )
      continue;
    if (filters.active && (v.terminal || v.is_backlogged)) continue;
    if ('integrity_error' in v) {
      const broken = broken_ticket(sql, row.id)!;
      if (
        filters.search !== null &&
        !JSON.stringify(broken).toLowerCase().includes(filters.search.toLowerCase())
      )
        continue;
      matches.push(broken);
      continue;
    }
    if (filters.is_backlogged !== null && Boolean(v.is_backlogged) !== filters.is_backlogged)
      continue;
    if (filters.worker_types.length && !filters.worker_types.includes(String(v.worker_type)))
      continue;
    if (!filters.include_terminal && v.terminal) continue;
    if (
      (filters.stages.length && !filters.stages.includes(String(v.stage))) ||
      filters.excluded_stages.includes(String(v.stage))
    )
      continue;
    if (filters.search) {
      const ticket = data.read_ticket(sql, row.id);
      const text = [
        v.title,
        row.recap,
        ...ticket.workflow.fields
          .filter((field) => Object.hasOwn(ticket.field_values, field.id))
          .map((field) => ticket.field_values[field.id]),
        row.pending_proposal ? (JSON.parse(row.pending_proposal) as { body: string }).body : '',
      ].join('\n');
      if (!text.toLowerCase().includes(filters.search.toLowerCase())) continue;
    }
    // The iPhone orders loaded rows by activity_at, then by title.
    matches.push({
      ...summary_row(row, v),
      ...(row.done_at != null ? { activity_at: row.done_at } : {}),
    });
  }
  const tickets = matches.slice(page.offset, page.offset + page.limit);
  return { tickets, page: pageFacts(matches.length, tickets.length, page) };
}
export interface TicketSummaryMatch {
  row: Json;
  /** Done uses completion time. Other needs use recent activity. */
  activity: number;
}
/**
 * Every Ticket summary that matches the filters, before need filtering and paging. A done or
 * backlogged match already carries `needs`, which reads no conversation. `not_shown` counts,
 * for the live scope, the done and backlogged Tickets that match every other filter.
 */
export function list_ticket_summaries(
  sql: ReadSql,
  filters: TicketListFilters,
  project_id: string | null,
  manager_id: string | null,
): { matches: TicketSummaryMatch[]; not_shown: { backlog: number; done: number } | null } {
  const records = summary_records(sql, filters.search);
  const matches: TicketSummaryMatch[] = [];
  const not_shown = filters.scope === 'live' ? { backlog: 0, done: 0 } : null;
  const wanted = (need: TicketNeed) => !filters.needs.length || filters.needs.includes(need);
  for (const row of records) {
    const v = JSON.parse(row.value) as Json;
    if (!in_manager(filters, v)) continue;
    if (
      (project_id !== null && v.project_id !== project_id) ||
      (manager_id !== null && v.manager_id !== manager_id)
    )
      continue;
    if (filters.machine_id !== null && v.machine_id !== filters.machine_id) continue;
    if (filters.unblocked && v.blocked !== false) continue;
    const activity = Number(row.done_at ?? v.updated_at ?? v.created_at ?? 0);
    if ('integrity_error' in v) {
      // A broken Ticket needs repair, so it is live whatever its stored Stage or backlog says.
      if (!['live', 'all'].includes(filters.scope) || !wanted('errored')) continue;
      const broken = broken_ticket(sql, row.id)!;
      if (
        filters.search !== null &&
        !JSON.stringify(broken).toLowerCase().includes(filters.search.toLowerCase())
      )
        continue;
      matches.push({ row: broken, activity });
      continue;
    }
    if (filters.worker_types.length && !filters.worker_types.includes(String(v.worker_type)))
      continue;
    if (
      (filters.stages.length && !filters.stages.includes(String(v.stage))) ||
      filters.excluded_stages.includes(String(v.stage))
    )
      continue;
    const settled_need = settled_ticket_group(v);
    const in_scope = filters.scope === 'all' || filters.scope === (settled_need ?? 'live');
    if (!in_scope && !not_shown) continue;
    if (settled_need !== null && !wanted(settled_need)) continue;
    if (filters.search) {
      // The stored columns hold the whole text, so no row needs a full Ticket read.
      const text = [
        v.title,
        row.recap,
        ...Object.values(JSON.parse(row.field_values) as Record<string, string>),
        row.pending_proposal ? (JSON.parse(row.pending_proposal) as { body: string }).body : '',
      ].join('\n');
      if (!text.toLowerCase().includes(filters.search.toLowerCase())) continue;
    }
    if (not_shown && settled_need !== null) {
      not_shown[settled_need]++;
      continue;
    }
    matches.push({
      row: {
        ...summary_row(row, v),
        ...(settled_need === null ? {} : { needs: settled_need }),
      },
      activity,
    });
  }
  return { matches, not_shown };
}
/**
 * Filter by need, order by need, then most recent activity, then id, and only then page.
 * Every match must already carry `needs`.
 */
export function page_ticket_summaries(
  matches: TicketSummaryMatch[],
  needs: readonly TicketNeed[],
  page: ListPageRequest,
): { tickets: Json[]; page: ReturnType<typeof pageFacts> } {
  checkPage(page);
  const rank = (match: TicketSummaryMatch) => TICKET_NEEDS.indexOf(match.row.needs as TicketNeed);
  const ordered = matches
    .filter((match) => !needs.length || needs.includes(match.row.needs as TicketNeed))
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        b.activity - a.activity ||
        (String(a.row.id) < String(b.row.id) ? -1 : String(a.row.id) > String(b.row.id) ? 1 : 0),
    );
  const tickets = ordered.slice(page.offset, page.offset + page.limit).map((match) => match.row);
  return { tickets, page: pageFacts(ordered.length, tickets.length, page) };
}
export function copy_text(sql: ReadSql, id: string): string {
  const broken = broken_ticket(sql, id);
  if (broken) return JSON.stringify(broken);
  const ticket = data.read_ticket(sql, id),
    ownership = ticket.workflow.stages.find((s) => s.id === ticket.stage)?.ownership_mode ?? null,
    summary = blocker_summary(sql, id);
  const show = (value: string | null | undefined) => value || '(none)';
  const field_blocks = ticket.workflow.fields
    .map((f) => `${f.id}:\n${show(ticket.field_values[f.id])}\n\n`)
    .join('');
  const blockers =
    summary.blocked_by
      .filter((r) => r.active)
      .map((r) => `- ${r.title} (${r.ticket_id}, ${r.stage})`)
      .join('\n') || '(none)';
  return `${ticket.title}\nstage: ${ticket.stage}\nemployee_backend: ${ticket.employee_backend}\nowner: ${ownership ?? '(none)'}\n\n${field_blocks}pending proposal:\n${show(ticket.pending_proposal?.body)}\nrecap:\n${show(ticket.recap)}\n\nblocked_by:\n${blockers}\n`;
}
