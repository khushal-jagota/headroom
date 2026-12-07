import { normalizeDefaultBranch } from '../../projects/logic/index.ts';
import { validate_recap } from '../logic/recap.ts';
import { require_usable_model } from '../../conversation/backend_state.ts';
/** Ticket transitions receive the caller's transaction and never open a second writer. */
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { ReadSql, TransactionSql, SqlValue } from '../../core/database/contracts.ts';
import { PlannerError, OWNER, legacyActor } from '../../core/contracts.ts';
import type { Principal } from '../../core/contracts.ts';
import { newId } from '../../core/ids.ts';
import { require_conversation_backend_key } from '../../conversation/contracts.ts';
import {
  whole_pick,
  type NamedChoice,
  type RunChoice,
} from '../../conversation/logic/run_choice.ts';
import { configured_worker_type_registry } from '../../worker_types/configuration.ts';
import { validate_workflow, validate_completion_stage } from '../logic/rules/workflow.ts';
import {
  workflow_from_preset,
  workflow_from_row,
  workflow_to_json,
} from '../../worker_types/store.ts';
import type { TicketWorkflowDefinition } from '../../worker_types/contracts.ts';
import { forget_notification_subject } from '../../notifications/attention.ts';
import { capture_gate, record_approval } from '../../attention/history.ts';
import * as decision_messages from './decision_messages.ts';
import * as step_attempts from './step_attempts.ts';
import { stage_ownership_mode } from '../logic/rules/stages.ts';
import { write_approval_note_notice } from '../../needs/data.ts';
import { StoredTicketIntegrityError } from '../contracts.ts';
import * as blocks from './blocks.ts';
import * as admission from '../logic/admission.ts';
import * as review from '../logic/rules/review.ts';
import * as turns from '../logic/rules/turns.ts';
import * as codec from '../logic/fields_codec.ts';
import * as decisions from '../logic/rules/decisions.ts';
import * as employee from '../logic/employee_configuration.ts';
import { derive_ticket_status } from '../logic/status_presentation.ts';
import { resolve_destination, ticket_locale } from '../../machines/data.ts';
import type { Decision } from '../logic/rules/decisions.ts';
import type {
  Ticket,
  TicketEdit,
  TicketFieldApproval,
  PendingTicketProposal,
  ProposalCommandRun,
  EmployeeLaunchConfiguration,
  ResolvedTicketCreationContext,
  TicketDeletion,
} from '../contracts.ts';
const equal = isDeepStrictEqual;
const compact = (value: unknown) => JSON.stringify(value);
export const principal_to_json = (p: Principal) => compact({ id: p.id, kind: p.kind });
function principal_from_json(raw: string): Principal {
  const value: unknown = JSON.parse(raw);
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('stored principal must be an object');
  const p = value as Record<string, unknown>,
    kind = String(p.kind),
    id = String(p.id);
  if (!['owner', 'chief', 'manager', 'ticket'].includes(kind))
    throw new Error('unknown principal kind');
  if (!id || id !== id.trim())
    throw new Error('principal id must be non-empty and must not contain outer whitespace');
  if ((kind === 'owner' || kind === 'chief') && id !== kind)
    throw new Error(`${kind} principal id must be ${kind}`);
  return { kind, id } as Principal;
}
function stored_locale(raw: unknown): Ticket['locale'] {
  if (raw === 'vps' || raw === 'external') return raw;
  throw new Error('invalid stored Ticket locale');
}
const field_ids = (t: Ticket) => t.workflow.fields.map((f) => f.id);
const index = (w: TicketWorkflowDefinition, s: string) => {
  const i = w.stages.findIndex((x) => x.id === s);
  if (i < 0) throw new PlannerError('validation', 'stage outside the linear order', { stage: s });
  return i;
};
const terminal = (t: Ticket) => t.workflow.stages[index(t.workflow, t.stage)]!.is_terminal;
function position(w: TicketWorkflowDefinition, stage: string, ceiling: string, historical = false) {
  review.validate_ticket_position(w, stage, ceiling, historical);
}
function holder(sql: ReadSql, p: Principal) {
  if (p.kind === 'manager' && !sql.get('SELECT 1 FROM managers WHERE id=?', [p.id]))
    throw new PlannerError('validation', 'ceiling holder does not exist', { holder: p });
}
function eligible(p: Principal, kind: string, id: string | null) {
  return (
    p.kind === 'owner' ||
    (kind === 'chief' ? p.kind === 'chief' : p.kind === 'manager' && p.id === id)
  );
}
function review_holder(
  sql: ReadSql,
  p: Principal,
  id: string,
  manager_kind: string,
  manager_id: string | null,
) {
  holder(sql, p);
  if (!eligible(p, manager_kind, manager_id))
    throw new PlannerError(
      'validation',
      "ceiling holder must be the user or the Ticket's direct manager; name an eligible holder explicitly",
      { holder: p, ticket_id: id },
    );
}
export const TICKET_STORED_COLUMNS = [
  'id',
  'title',
  'worker_type',
  'workflow_json',
  'employee_backend',
  'employee_launch_model',
  'employee_launch_reasoning_effort',
  'stage',
  'deadline',
  'starting_branch',
  'project_id',
  'manager_id',
  'recap',
  'recap_updated_at',
  'recap_stage_changed',
  'ceiling',
  'conversation_id',
  'field_values',
  'field_approvals',
  'created_at',
  'updated_at',
  'pending_proposal',
  'ceiling_holder',
  'proposal_id',
  'manager_kind',
  'is_backlogged',
  'locale',
  'machine_id',
] as const;
type Stored = Record<string, unknown> & {
  id: string;
  title: string;
  workflow_json: string;
  field_values: string;
  field_approvals: string;
  pending_proposal: string | null;
  ceiling_holder: string;
  stage: string;
  ceiling: string;
  has_live_blocker: number;
};
export function _ticket_row(sql: ReadSql, id: string): Stored {
  const row = sql.get<Stored>(
    `SELECT ${TICKET_STORED_COLUMNS.map((c) => 'tickets.' + c).join(',')},CASE WHEN tickets.manager_id IS NOT NULL THEN managers.project_id ELSE tickets.project_id END effective_project_id,projects.name project_name,managers.title manager_title,EXISTS(SELECT 1 FROM ticket_blocks JOIN tickets blocker ON blocker.id=ticket_blocks.blocking_ticket_id WHERE ticket_blocks.blocked_ticket_id=tickets.id AND blocker.stage != 'done') has_live_blocker FROM tickets LEFT JOIN managers ON managers.id=tickets.manager_id LEFT JOIN projects ON projects.id=CASE WHEN tickets.manager_id IS NOT NULL THEN managers.project_id ELSE tickets.project_id END WHERE tickets.id=?`,
    [id],
  );
  if (!row) throw new PlannerError('not_found', 'ticket not found', { ticket_id: id });
  return row;
}
export function read_ticket(sql: ReadSql, id: string): Ticket {
  const r = _ticket_row(sql, id),
    workflow = workflow_from_row(r);
  position(workflow, r.stage, r.ceiling, true);
  const values = codec.values_from_json(
    r.field_values,
    workflow.fields.map((f) => f.id),
  );
  const pending = codec.proposal_from_json(r.pending_proposal);
  const step_attempt = step_attempts.read_open_attempt(sql, r.id);
  const status = derive_ticket_status({
    has_pending_proposal: pending !== null,
    step_attempt_state: step_attempt?.state ?? null,
    stage_ownership_mode: workflow.stages.find((stage) => stage.id === r.stage)?.ownership_mode,
    has_live_blocker: !!r.has_live_blocker,
  });
  return {
    id: r.id,
    title: r.title,
    worker_type: r.worker_type as string | null,
    workflow,
    employee_backend: String(r.employee_backend),
    employee_launch_model: r.employee_launch_model as string | null,
    employee_launch_reasoning_effort: r.employee_launch_reasoning_effort as string | null,
    stage: r.stage,
    deadline: r.deadline as string | null,
    starting_branch: r.starting_branch as string | null,
    project_id: r.effective_project_id as string | null,
    project_name: r.project_name as string | null,
    manager_id: r.manager_id as string | null,
    manager_kind: String(r.manager_kind),
    manager_title: r.manager_title as string | null,
    recap: String(r.recap),
    recap_updated_at: r.recap_updated_at == null ? null : Number(r.recap_updated_at),
    recap_stage_changed: Boolean(r.recap_stage_changed),
    ceiling: r.ceiling,
    ceiling_holder: principal_from_json(r.ceiling_holder),
    ticket_status: status,
    step_attempt,
    conversation_id: r.conversation_id as string | null,
    field_values: values,
    field_approvals: codec.approvals_from_json(r.field_approvals, values),
    pending_proposal: pending,
    created_at: Number(r.created_at),
    updated_at: Number(r.updated_at),
    locale: stored_locale(r.locale),
    machine_id: String(r.machine_id),
    is_backlogged: !!r.is_backlogged,
    proposal_id: Number(r.proposal_id),
  };
}
export function load_ticket_for_write(sql: ReadSql, id: string, startup_audit = false): Ticket {
  const reason = sql.get<{
    integrity_error_reason: string | null;
  }>('SELECT integrity_error_reason FROM tickets WHERE id=?', [id]);
  if (!startup_audit && reason?.integrity_error_reason)
    throw new StoredTicketIntegrityError(id, reason.integrity_error_reason);
  const t = read_ticket(sql, id);
  position(t.workflow, t.stage, t.ceiling, startup_audit);
  holder(sql, t.ceiling_holder);
  codec.validate_state(t.field_values, t.pending_proposal, t.stage, {
    worker_type_definition: t.workflow,
  });
  return t;
}
export function read_ticket_by_conversation_id(sql: ReadSql, id: string): Ticket {
  const rows = sql.all<{
    id: string;
  }>(
    'SELECT tickets.id FROM tickets JOIN ticket_conversations ON ticket_conversations.ticket_id=tickets.id WHERE ticket_conversations.conversation_id=? ORDER BY tickets.id',
    [id],
  );
  if (!rows.length)
    throw new PlannerError('not_found', 'no ticket owns this Employee session', {
      conversation_id: id,
    });
  if (rows.length > 1)
    throw new PlannerError('validation', 'multiple tickets own this Employee session', {
      conversation_id: id,
      ticket_ids: rows.map((r) => r.id),
    });
  return read_ticket(sql, rows[0]!.id);
}
function placement(
  sql: ReadSql,
  p: string | null,
  m: string | null,
  blockers: readonly string[] = [],
) {
  if (m !== null) {
    const row = sql.get<{
      project_id: string;
    }>('SELECT project_id FROM managers WHERE id=?', [m]);
    if (!row) throw new PlannerError('not_found', 'manager not found', { manager_id: m });
    if (p !== row.project_id)
      throw new PlannerError('validation', 'ticket placement does not match manager');
  }
  if (p !== null && !sql.get('SELECT 1 FROM projects WHERE id=?', [p]))
    throw new PlannerError('validation', 'invalid project_id', { project_id: p });
  for (const b of blockers)
    if (!sql.get('SELECT 1 FROM tickets WHERE id=?', [b]))
      throw new PlannerError(
        'ticket_block_invalid',
        'blocking_ticket_id must be an existing ticket',
        { blocking_ticket_id: b },
      );
}
export interface CreationOptions {
  title: string;
  principal: Principal;
  now: number;
  title_max_chars: number;
  worker_type: string | null;
  workflow?: TicketWorkflowDefinition | null;
  brief?: string | null;
  starting_branch?: string | null;
  project_id?: string | null;
  deadline?: string | null;
  manager_id?: string | null;
  manager_kind?: string | null;
  machine_id?: string | null;
  employee_backend?: string | null;
  employee_launch_model?: string | null;
  /** Absent keeps the Worker type's effort; null names the model's default. */
  employee_launch_reasoning_effort?: string | null;
  model_source_is_historical?: boolean;
  blocked_by_ticket_ids?: string[] | null;
  stated_ceiling?: string | null;
  stated_holder?: Principal | null;
}
/** The choice a new Ticket saves: what the creator named, completed from its Worker type. */
export function requested_ticket_launch_configuration(
  worker_type: string | null,
  o: Pick<
    CreationOptions,
    'employee_backend' | 'employee_launch_model' | 'employee_launch_reasoning_effort'
  > = {},
): EmployeeLaunchConfiguration {
  const effort = o.employee_launch_reasoning_effort;
  if (effort != null && (typeof effort !== 'string' || !effort.trim()))
    throw new PlannerError(
      'validation',
      'employee_launch_reasoning_effort must be a nonblank string',
    );
  const named: NamedChoice = {
    backend_key: o.employee_backend ? require_conversation_backend_key(o.employee_backend) : null,
    model: o.employee_launch_model,
    reasoning_effort: effort,
  };
  let base: RunChoice;
  if (worker_type === null) {
    if (!named.backend_key || !named.model?.trim())
      throw new PlannerError(
        'validation',
        'a custom Ticket without a preset requires an explicit backend and model',
      );
    base = { backend_key: named.backend_key, model: named.model, reasoning_effort: null };
  } else {
    const profile = configured_worker_type_registry().require(worker_type).worker_profile;
    base = {
      backend_key: require_conversation_backend_key(profile.default_backend),
      model: profile.default_model,
      reasoning_effort: profile.default_reasoning_effort ?? null,
    };
  }
  // A creator who names another model than the Worker type's, and no effort, gets that
  // model's default: the type's effort was chosen for its own model.
  const other_model =
    named.model != null && named.model.trim() !== '' && named.model !== base.model;
  const choice =
    whole_pick(
      other_model && named.reasoning_effort === undefined
        ? { ...named, reasoning_effort: null }
        : named,
      base,
      { backend_fixed: false },
    ) ?? base;
  return {
    employee_backend: choice.backend_key,
    employee_launch_model: choice.model,
    employee_launch_reasoning_effort: choice.reasoning_effort,
  };
}
export function resolve_ticket_draft_context(
  sql: ReadSql,
  o: Omit<CreationOptions, 'title' | 'principal' | 'now' | 'title_max_chars'>,
): ResolvedTicketCreationContext {
  admission.validate_deadline(o.deadline ?? null);
  if (o.worker_type !== null) {
    admission.require_creatable_worker_type(o.worker_type);
    configured_worker_type_registry().require(o.worker_type);
  }
  const launch_configuration = requested_ticket_launch_configuration(o.worker_type, o);
  const { machine_id, locale } = resolve_destination(sql, o.machine_id ?? null);
  require_usable_model(
    sql,
    require_conversation_backend_key(launch_configuration.employee_backend),
    launch_configuration.employee_launch_model!,
    machine_id,
  );
  let p = o.project_id ?? null;
  const m = o.manager_id ?? null;
  if (m !== null && p === null)
    p =
      sql.get<{
        project_id: string;
      }>('SELECT project_id FROM managers WHERE id=?', [m])?.project_id ?? null;
  placement(sql, p, m, o.blocked_by_ticket_ids ?? []);
  return { locale, machine_id, launch_configuration, project_id: p };
}
export function resolve_ticket_creation_context(
  sql: ReadSql,
  o: CreationOptions,
): ResolvedTicketCreationContext {
  admission.validate_title(o.title, o.title_max_chars);
  return resolve_ticket_draft_context(sql, o);
}
export function create_ticket(tx: TransactionSql, o: CreationOptions): Ticket {
  const m = o.manager_id ?? null,
    kind = o.manager_kind || (m ? 'manager' : 'chief');
  if (!['chief', 'manager'].includes(kind) || (kind === 'manager') !== (m !== null))
    throw new PlannerError('validation', 'manager kind does not match assignment');
  admission.validate_title(o.title, o.title_max_chars);
  admission.validate_deadline(o.deadline ?? null);
  let workflow = o.workflow;
  if (!workflow) {
    if (o.worker_type === null)
      throw new PlannerError('validation', 'a Ticket requires a preset or custom workflow');
    workflow = workflow_from_preset(configured_worker_type_registry().require(o.worker_type));
  } else {
    validate_workflow(workflow);
    if (workflow.specialist_skill !== null)
      throw new PlannerError('validation', 'a custom workflow cannot select a specialist skill');
  }
  validate_completion_stage(workflow);
  if (o.brief?.trim() && workflow.stages[0]!.gating_field !== 'brief')
    throw new PlannerError(
      'validation',
      'supplied brief requires brief as the first workflow gate',
    );
  if (o.stated_ceiling != null) admission.validate_creation_ceiling(o.stated_ceiling);
  const id = newId('t'),
    context = resolve_ticket_creation_context(tx, o),
    initial = workflow.stages[0]!.id;
  let stage = initial;
  const p = o.stated_holder ?? o.principal;
  review_holder(tx, p, id, kind, m);
  const ceiling =
    o.stated_ceiling == null ? initial : review.resolve_ceiling(workflow, o.stated_ceiling);
  admission.validate_creation_ceiling(ceiling);
  const values: Record<string, string> = {},
    approvals: Record<string, TicketFieldApproval> = {};
  let proposal: PendingTicketProposal | null = null;
  if (o.brief?.trim()) {
    if (index(workflow, initial) < index(workflow, ceiling)) {
      stage = workflow.stages[1]!.id;
      values.brief = o.brief;
      approvals.brief = { method: 'auto_accept', principal: null, display_label: 'Auto-accepted' };
    } else
      proposal = {
        field: 'brief',
        body: o.brief,
        proposed_by: legacyActor(o.principal),
        created_at: o.now,
      };
  }
  const launch = context.launch_configuration;
  tx.run(
    "INSERT INTO tickets (id,title,worker_type,workflow_json,employee_backend,employee_launch_model,employee_launch_reasoning_effort,stage,deadline,project_id,manager_id,manager_kind,recap,ceiling,ceiling_holder,conversation_id,field_values,field_approvals,pending_proposal,proposal_id,created_at,updated_at,locale,machine_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?, '',?,?,NULL,?,?,?,?,?,?,?,?)",
    [
      id,
      o.title,
      o.worker_type,
      workflow_to_json(workflow),
      launch.employee_backend,
      launch.employee_launch_model,
      launch.employee_launch_reasoning_effort,
      stage,
      o.deadline ?? null,
      m === null ? context.project_id : null,
      m,
      kind,
      ceiling,
      principal_to_json(p),
      codec.values_to_json(values),
      codec.approvals_to_json(approvals),
      codec.proposal_to_json(proposal),
      Number(proposal !== null),
      o.now,
      o.now,
      context.locale,
      context.machine_id,
    ],
  );
  if (o.starting_branch != null)
    tx.run('UPDATE tickets SET starting_branch=? WHERE id=?', [
      normalizeDefaultBranch(o.starting_branch),
      id,
    ]);
  step_attempts.open_next_attempt(tx, id, o.now);
  for (const b of o.blocked_by_ticket_ids ?? []) blocks.add_ticket_block(tx, b, id, o.now);
  return load_ticket_for_write(tx, id);
}
export function _apply_decision(
  tx: TransactionSql,
  t: Ticket,
  d: Decision,
  now: number,
  o: {
    newly_filed_proposal?: boolean;
  } = {},
): Ticket {
  holder(tx, d.ceiling_holder);
  position(t.workflow, d.stage, d.ceiling);
  codec.validate_state(d.field_values, d.pending_proposal, d.stage, {
    worker_type_definition: t.workflow,
  });
  const blocked = tx.all<{
    blocked_ticket_id: string;
  }>(
    'SELECT blocked_ticket_id FROM ticket_blocks WHERE blocking_ticket_id=? ORDER BY blocked_ticket_id',
    [t.id],
  );
  if ((t.stage !== 'done') !== (d.stage !== 'done') && d.stage !== 'done')
    for (const b of blocked)
      if (blocks.would_create_active_ticket_block_cycle(tx, t.id, b.blocked_ticket_id))
        throw new PlannerError(
          'ticket_block_cycle',
          'ticket stage change would activate a Ticket block cycle',
          { blocking_ticket_id: t.id, blocked_ticket_id: b.blocked_ticket_id },
        );
  const stored = _ticket_row(tx, t.id);
  tx.run(
    'UPDATE tickets SET field_values=?,field_approvals=?,pending_proposal=?,proposal_id=proposal_id+?,stage=?,ceiling=?,ceiling_holder=?,updated_at=?,recap_stage_changed=? WHERE id=?',
    [
      codec.replace_declared_values(stored.field_values, d.field_values, field_ids(t)),
      codec.replace_declared_approvals(stored.field_approvals, d.field_approvals, field_ids(t)),
      codec.proposal_to_json(d.pending_proposal),
      Number(!!o.newly_filed_proposal && d.pending_proposal !== null),
      d.stage,
      d.ceiling,
      principal_to_json(d.ceiling_holder),
      now,
      Number(t.recap_stage_changed || (d.stage !== t.stage && !!t.recap.trim())),
      t.id,
    ],
  );
  if (d.stage !== t.stage) {
    // Each entry into a stage is a new attempt. Done ends the step.
    if (d.stage === 'done') step_attempts.end_for_done(tx, t.id, now);
    else step_attempts.open_next_attempt(tx, t.id, now);
  }
  if ((t.stage !== 'done') !== (d.stage !== 'done'))
    for (const b of blocked) {
      if (d.stage === 'done')
        tx.run('DELETE FROM ticket_blocks WHERE blocking_ticket_id=? AND blocked_ticket_id=?', [
          t.id,
          b.blocked_ticket_id,
        ]);
      blocks.touch_blocked_ticket(tx, b.blocked_ticket_id, now);
    }
  return read_ticket(tx, t.id);
}
export function file_current_proposal(
  tx: TransactionSql,
  id: string,
  o: {
    body: string;
    principal: Principal;
    now: number;
    /** Refuse the proposal when the Ticket is not at this Stage. */
    expected_stage?: string | null;
    /** The command run whose output this is. Only a command stage's run files its proposal. */
    command_run?: ProposalCommandRun & { attempt_id: number };
  },
): Ticket {
  if (o.principal.kind !== 'ticket' || o.principal.id !== id)
    throw new PlannerError(
      'agent_forbidden',
      "only the Ticket's own Worker can file its proposal",
      { ticket_id: id },
    );
  const t = load_ticket_for_write(tx, id);
  if (o.expected_stage != null && o.expected_stage !== t.stage)
    throw new PlannerError(
      'validation',
      `Ticket is at Stage ${t.stage}, not ${o.expected_stage}. The proposal was not filed.`,
      { stage: t.stage, expected_stage: o.expected_stage },
    );
  const command_stage = t.workflow.stages[index(t.workflow, t.stage)]!.ownership_mode === 'command';
  if (command_stage !== (o.command_run !== undefined))
    throw new PlannerError(
      'validation',
      command_stage
        ? `Stage ${t.stage} is a command stage: Panels files its proposal from the command output. The proposal was not filed.`
        : `Stage ${t.stage} is not a command stage.`,
      { ticket_id: id, stage: t.stage },
    );
  const parked = review.proposal_reviewer({
    stage: t.stage,
    ceiling: t.ceiling,
    holder: t.ceiling_holder,
    workflow: t.workflow,
  });
  const d = decisions.decide_file_proposal(t, {
    body: o.body,
    principal: o.principal,
    now: o.now,
    parked_destination: parked,
    worker_type_definition: t.workflow,
    command_run:
      o.command_run === undefined
        ? undefined
        : {
            run_record: o.command_run.run_record,
            checkout_changed: o.command_run.checkout_changed,
          },
  });
  const updated = _apply_decision(tx, t, d, o.now, { newly_filed_proposal: true });
  // Filing the proposal ends the attempt. An auto-accept already opened the next stage's one.
  if (updated.stage === t.stage) step_attempts.close_open_attempt(tx, id, o.now);
  return load_ticket_for_write(tx, id);
}
/** Files the proposal and names the Stage it was filed at, which an auto-accept can move past. */
export function file_proposal_with_stage(
  tx: TransactionSql,
  id: string,
  o: Parameters<typeof file_current_proposal>[2],
): { ticket: Ticket; filed_stage: string } {
  const filed_stage = load_ticket_for_write(tx, id).stage;
  return { ticket: file_current_proposal(tx, id, o), filed_stage };
}
function explicit_approval(sql: ReadSql, p: Principal): TicketFieldApproval {
  let name =
    p.kind === 'owner'
      ? 'Owner'
      : p.kind === 'chief'
        ? 'Chief'
        : sql.get<{
            title: string;
          }>('SELECT title FROM managers WHERE id=?', [p.id])?.title;
  if (!name) throw new PlannerError('not_found', 'approving manager not found');
  return { method: 'explicit_accept', principal: p, display_label: `Approved by ${name}` };
}
/** A decision names the proposal it decides, and that proposal must still be parked. */
function require_parked(t: Ticket, proposal_id: number | bigint): void {
  if (t.pending_proposal === null || BigInt(t.proposal_id) !== BigInt(proposal_id))
    throw new PlannerError(
      'validation',
      'the visible proposal changed; read it again before deciding',
      { ticket_id: t.id },
    );
}
export interface AcceptOptions {
  field?: string;
  principal: Principal;
  now: number;
  next_ceiling?: string | null;
  next_holder?: Principal | null;
  /** The parked proposal this approval decides. */
  proposal_id: number | bigint;
  message?: string | null;
  /** The decide operation, which names the decision note. */
  decision_id: string;
}
/** Where an approval's note went, said back to the approver when it is not only the opener. */
export const NOTE_TO_COMMAND_AND_WORKER =
  'The next Stage is a command. The note went to the command, and to the Worker as a message.';
/**
 * An approval's note rides on the next attempt's opener. Before a command stage the opener is the
 * command, so the Worker would never see the note: it hears it as a message too.
 */
export function approval_note_reaches_command(ticket: Ticket, message: string | null): boolean {
  return (
    !!message?.trim() &&
    stage_ownership_mode(ticket.stage, { worker_type_definition: ticket.workflow }) === 'command'
  );
}
export function accept_proposal(
  tx: TransactionSql,
  id: string,
  fieldOrOptions: string | AcceptOptions,
  options?: AcceptOptions,
): Ticket {
  const o = typeof fieldOrOptions === 'string' ? options! : fieldOrOptions,
    field = typeof fieldOrOptions === 'string' ? fieldOrOptions : o.field!;
  const t = load_ticket_for_write(tx, id);
  decision_messages.validate_request(o.message ?? null, o.proposal_id);
  let request_ceiling = o.next_ceiling ?? null;
  if (
    request_ceiling !== null &&
    request_ceiling !== 'none' &&
    !t.workflow.stages.some((s) => s.id === request_ceiling)
  ) {
    const alias = t.workflow.stages.find((s) => s.gating_field === request_ceiling);
    if (!alias)
      throw new PlannerError('scope_invalid', 'unknown next_ceiling', {
        next_ceiling: request_ceiling,
      });
    request_ceiling = alias.id;
  }
  require_parked(t, o.proposal_id);
  const d = decisions.decide_accept(t, {
    field,
    next_ceiling: request_ceiling,
    next_holder: o.next_holder ?? null,
    worker_type_definition: t.workflow,
    approval: explicit_approval(tx, o.principal),
  });
  review_holder(tx, d.ceiling_holder, id, t.manager_kind, t.manager_id);
  const note = decision_messages.note_text(tx, t, {
    action: 'approved',
    field,
    principal: o.principal,
    message: o.message ?? null,
  });
  _apply_decision(tx, t, d, o.now);
  step_attempts.add_decision_note(tx, id, { operation_id: o.decision_id, text: note });
  const next = load_ticket_for_write(tx, id);
  if (approval_note_reaches_command(next, o.message ?? null)) {
    const stage = next.workflow.stages.find((value) => value.id === next.stage)!;
    write_approval_note_notice(tx, {
      ticket_id: id,
      operation_id: o.decision_id,
      summary: `${note} The next Stage, '${stage.label}', is a command that Panels runs, and the note went to it too.`,
      now: o.now,
    });
  }
  record_approval(tx, {
    ticket_id: id,
    field,
    principal: o.principal,
    method: 'explicit_accept',
    now: o.now,
  });
  return load_ticket_for_write(tx, id);
}
export function require_reject(
  sql: ReadSql,
  id: string,
  o: {
    principal: Principal;
    has_guidance: boolean;
  },
): Ticket {
  const t = load_ticket_for_write(sql, id);
  decisions.decide_reject(t, {
    principal: o.principal,
    has_guidance: o.has_guidance,
    worker_type_definition: t.workflow,
  });
  return t;
}
export function reject_proposal(
  tx: TransactionSql,
  id: string,
  o: {
    message: string | null;
    principal: Principal;
    now: number;
    expected_proposal?: PendingTicketProposal | null;
    /** The parked proposal this send back decides. */
    proposal_id: number | bigint;
    /** The decide operation, which names the decision note. */
    decision_id: string;
  },
): Ticket {
  if (o.message !== null) admission.validate_revision_guidance(o.message);
  const t = load_ticket_for_write(tx, id);
  const field = t.workflow.stages[index(t.workflow, t.stage)]!.gating_field;
  decision_messages.validate_request(o.message, o.proposal_id);
  require_parked(t, o.proposal_id);
  if (o.expected_proposal && !equal(t.pending_proposal, o.expected_proposal))
    throw new PlannerError('validation', 'proposal changed before revision guidance was applied', {
      ticket_id: id,
      field: t.workflow.stages[index(t.workflow, t.stage)]!.gating_field,
    });
  const d = decisions.decide_reject(t, {
    principal: o.principal,
    has_guidance: o.message !== null,
    worker_type_definition: t.workflow,
  });
  const note = decision_messages.note_text(tx, t, {
    action: 'sent back',
    field: field!,
    principal: o.principal,
    message: o.message,
  });
  _apply_decision(tx, t, d, o.now);
  // A send back starts a new attempt at the same stage, and its opener carries the note.
  step_attempts.open_next_attempt(tx, id, o.now);
  step_attempts.add_decision_note(tx, id, { operation_id: o.decision_id, text: note });
  return load_ticket_for_write(tx, id);
}
export function set_ticket_backlog(
  tx: TransactionSql,
  id: string,
  o: {
    is_backlogged: boolean;
    principal: Principal;
    now: number;
  },
): Ticket {
  const t = load_ticket_for_write(tx, id);
  if (terminal(t))
    throw new PlannerError('validation', 'terminal Tickets cannot change backlog state');
  if (t.is_backlogged !== o.is_backlogged)
    tx.run('UPDATE tickets SET is_backlogged=?,updated_at=? WHERE id=?', [
      Number(o.is_backlogged),
      o.now,
      id,
    ]);
  return load_ticket_for_write(tx, id);
}
function release_holder(tx: TransactionSql, id: string, now: number) {
  const t = read_ticket(tx, id);
  if (eligible(t.ceiling_holder, t.manager_kind, t.manager_id)) return;
  tx.run('UPDATE tickets SET ceiling_holder=?,updated_at=? WHERE id=?', [
    principal_to_json(OWNER),
    now,
    id,
  ]);
}
export function edit_ticket(
  tx: TransactionSql,
  id: string,
  o: {
    edit: TicketEdit;
    title_max_chars: number;
    principal: Principal;
    now: number;
    /** This write empties the recap because a fresh one was asked for. */
    recap_requested?: boolean;
  },
): Ticket {
  const t = load_ticket_for_write(tx, id),
    e = o.edit;
  const title = e.title ?? t.title,
    deadline = 'deadline' in e ? e.deadline! : t.deadline;
  let manager_id = 'manager_id' in e ? e.manager_id! : t.manager_id,
    manager_kind = t.manager_kind;
  if (e.manager) {
    if ('manager_id' in e) throw new PlannerError('validation', 'use only manager for assignment');
    admission.validate_manager(e.manager);
    manager_kind = e.manager.kind;
    manager_id = e.manager.kind === 'manager' ? e.manager.id : null;
  } else if ('manager_id' in e) manager_kind = manager_id === null ? 'chief' : 'manager';
  const old = tx.get<{
    project_id: string | null;
  }>('SELECT project_id FROM tickets WHERE id=?', [id])!.project_id;
  let effective: string | null, stored: string | null;
  if (manager_id !== null) {
    const m = tx.get<{
      project_id: string;
    }>('SELECT project_id FROM managers WHERE id=?', [manager_id]);
    if (!m) throw new PlannerError('not_found', 'manager not found', { manager_id });
    effective = m.project_id;
    if ('project_id' in e && e.project_id !== effective)
      throw new PlannerError('validation', 'ticket placement does not match manager');
    stored = null;
  } else {
    effective = 'project_id' in e ? e.project_id! : t.project_id;
    stored = effective;
  }
  if (title !== t.title) admission.validate_title(title, o.title_max_chars);
  admission.validate_deadline(deadline);
  placement(tx, effective, manager_id);
  const changes: Record<string, SqlValue> = {};
  for (const [key, before, after] of [
    ['title', t.title, title],
    ['deadline', t.deadline, deadline],
    [
      'starting_branch',
      t.starting_branch,
      'starting_branch' in e ? normalizeDefaultBranch(e.starting_branch!) : t.starting_branch,
    ],
    ['project_id', old, stored],
    ['manager_id', t.manager_id, manager_id],
    ['manager_kind', t.manager_kind, manager_kind],
  ] as const)
    if (before !== after) changes[key] = after;
  if ('recap' in e) {
    validate_recap(e.recap!);
    changes.recap = e.recap!;
    changes.recap_updated_at = e.recap!.trim() ? o.now : null;
    changes.recap_stage_changed = 0;
    changes.recap_requested_at = o.recap_requested ? o.now : null;
  }
  if (e.field_values && Object.keys(e.field_values).length) {
    let d = t;
    for (const [field, body] of Object.entries(e.field_values)) {
      const decision = decisions.decide_edit_settled_field(d, {
        field,
        new_body: body,
        replaced_body: e.replaced_field_values?.[field],
        worker_type_definition: t.workflow,
      });
      d = { ...d, field_values: decision.field_values, field_approvals: decision.field_approvals };
    }
    const row = _ticket_row(tx, id);
    changes.field_values = codec.replace_declared_values(
      row.field_values,
      d.field_values,
      field_ids(t),
    );
    changes.field_approvals = codec.replace_declared_approvals(
      row.field_approvals,
      d.field_approvals,
      field_ids(t),
    );
  }
  if ('ceiling' in e) {
    const d = decisions.decide_set_ceiling(t, {
      ceiling: e.ceiling!,
      worker_type_definition: t.workflow,
    });
    if (d.ceiling !== t.ceiling) {
      position(t.workflow, t.stage, d.ceiling);
      changes.ceiling = d.ceiling;
    }
  }
  if (e.ceiling_holder) {
    review_holder(tx, e.ceiling_holder, id, manager_kind, manager_id);
    if (!equal(e.ceiling_holder, t.ceiling_holder))
      changes.ceiling_holder = principal_to_json(e.ceiling_holder);
  }
  const readdress = !!t.pending_proposal && 'ceiling_holder' in changes;
  if (readdress) changes.proposal_id = t.proposal_id + 1;
  if (!Object.keys(changes).length) return t;
  tx.run(
    `UPDATE tickets SET ${Object.keys(changes)
      .map((k) => k + '=?')
      .join(',')},updated_at=? WHERE id=?`,
    [...Object.values(changes), o.now, id],
  );
  if (!e.ceiling_holder && 'manager_id' in changes) release_holder(tx, id, o.now);
  const u = load_ticket_for_write(tx, id);
  return u;
}
export function classify_ticket(
  tx: TransactionSql,
  id: string,
  o: {
    manager_id: string;
    principal: Principal;
    now: number;
  },
): Ticket {
  const t = load_ticket_for_write(tx, id);
  if (!tx.get('SELECT project_id FROM managers WHERE id=?', [o.manager_id]))
    throw new PlannerError('not_found', 'manager not found', { manager_id: o.manager_id });
  if (t.manager_id === o.manager_id) return t;
  tx.run(
    "UPDATE tickets SET manager_id=?,manager_kind='manager',project_id=NULL,updated_at=? WHERE id=?",
    [o.manager_id, o.now, id],
  );
  release_holder(tx, id, o.now);
  const u = load_ticket_for_write(tx, id);
  return u;
}
export function unclassify_ticket(
  tx: TransactionSql,
  id: string,
  o: {
    manager_id: string;
    principal: Principal;
    now: number;
  },
): Ticket {
  const t = load_ticket_for_write(tx, id),
    m = tx.get<{
      project_id: string;
    }>('SELECT project_id FROM managers WHERE id=?', [o.manager_id]);
  if (!m) throw new PlannerError('not_found', 'manager not found', { manager_id: o.manager_id });
  if (t.manager_id === null) return t;
  if (t.manager_id !== o.manager_id)
    throw new PlannerError('validation', 'Ticket has a different Manager');
  tx.run(
    "UPDATE tickets SET manager_id=NULL,manager_kind='chief',project_id=?,updated_at=? WHERE id=?",
    [m.project_id, o.now, id],
  );
  release_holder(tx, id, o.now);
  const u = load_ticket_for_write(tx, id);
  return u;
}
/** The choice a Ticket's next conversation starts with. Creation saves one on every Ticket. */
export function ticket_run_choice(t: Ticket): RunChoice {
  if (t.employee_launch_model === null)
    throw new PlannerError('validation', 'this Ticket has no saved model', { ticket_id: t.id });
  return {
    backend_key: require_conversation_backend_key(t.employee_backend),
    model: t.employee_launch_model,
    reasoning_effort: t.employee_launch_reasoning_effort,
  };
}
export function employee_launch_configuration(t: Ticket): EmployeeLaunchConfiguration {
  return {
    employee_backend: t.employee_backend,
    employee_launch_model: t.employee_launch_model,
    employee_launch_reasoning_effort: t.employee_launch_reasoning_effort,
  };
}
export function employee_configuration_editable(t: Ticket): boolean {
  return t.conversation_id === null && t.step_attempt?.state !== 'active';
}
export function write_employee_configuration(
  tx: TransactionSql,
  id: string,
  o: EmployeeLaunchConfiguration & {
    now: number;
  },
): Ticket {
  const backend = require_conversation_backend_key(o.employee_backend);
  const t = load_ticket_for_write(tx, id);
  require_usable_model(tx, backend, o.employee_launch_model!, t.machine_id);
  const current = employee_launch_configuration(t),
    d = employee.normalize_employee_launch_configuration(current, o);
  if (equal(current, d)) return t;
  if (!employee_configuration_editable(t))
    throw new PlannerError(
      'already_running',
      'Employee configuration is frozen while a conversation or a worker step holds it',
      { ticket_id: id },
    );
  tx.run(
    'UPDATE tickets SET employee_backend=?,employee_launch_model=?,employee_launch_reasoning_effort=?,updated_at=? WHERE id=?',
    [d.employee_backend, d.employee_launch_model, d.employee_launch_reasoning_effort, o.now, id],
  );
  return load_ticket_for_write(tx, id);
}
export function write_ticket_conversation_start(
  tx: TransactionSql,
  id: string,
  o: {
    conversation_id: string;
    backend: string;
    model: string | null;
    reasoning_effort: string | null;
    now: number;
  },
): Ticket {
  load_ticket_for_write(tx, id);
  if (
    tx.run(
      'UPDATE tickets SET conversation_id=?,updated_at=? WHERE id=? AND conversation_id IS NULL',
      [o.conversation_id, o.now, id],
    ).changes
  )
    tx.run('INSERT INTO ticket_conversations (conversation_id,ticket_id) VALUES (?,?)', [
      o.conversation_id,
      id,
    ]);
  return load_ticket_for_write(tx, id);
}
export function remove_ticket_conversation_start(
  tx: TransactionSql,
  id: string,
  o: {
    conversation_id: string;
    now: number;
  },
): void {
  load_ticket_for_write(tx, id);
  tx.run('UPDATE tickets SET conversation_id=NULL,updated_at=? WHERE id=? AND conversation_id=?', [
    o.now,
    id,
    o.conversation_id,
  ]);
  tx.run('DELETE FROM ticket_conversations WHERE ticket_id=? AND conversation_id=?', [
    id,
    o.conversation_id,
  ]);
}
export function clear_ticket_conversation_link(
  tx: TransactionSql,
  id: string,
  o: {
    expected_conversation_id: string;
    now: number;
  },
): boolean {
  load_ticket_for_write(tx, id);
  const changed = !!tx.run(
    'UPDATE tickets SET conversation_id=NULL,updated_at=? WHERE id=? AND conversation_id=?',
    [o.now, id, o.expected_conversation_id],
  ).changes;
  return changed;
}
/**
 * Delivery proved that the old Worker stopped. The open attempt closes whatever its state, the
 * old conversation link goes, and a queued attempt opens for the mover to start. It carries the
 * notes whose opener never reached the agent.
 */
export function restart_worker_step(
  tx: TransactionSql,
  id: string,
  o: { killed_conversation_id: string | null; now: number },
): void {
  step_attempts.open_next_attempt(tx, id, o.now);
  if (o.killed_conversation_id !== null)
    clear_ticket_conversation_link(tx, id, {
      expected_conversation_id: o.killed_conversation_id,
      now: o.now,
    });
}
/**
 * A delete that goes ahead while a command runs ends the step first: the attempt closes and no
 * new one opens. Its turn is the run, so the mover stops the run as it does for a send back.
 */
export function close_step_for_delete(tx: TransactionSql, id: string, o: { now: number }): void {
  step_attempts.close_open_attempt(tx, id, o.now);
}
/**
 * The `may_start_turn` hook that the server gives the conversation record: may this sender start
 * a turn in this conversation, and if not, why. It reads the door's turn rule for the Ticket that
 * owns the conversation. Panels itself, such as an idle compaction, has no sender and is not the
 * owner. A conversation that a Ticket replaced takes no idle compaction. Read-only.
 */
export function may_start_turn(
  sql: ReadSql,
  conversation_id: string,
  sender: Principal | null,
  reason: 'message' | 'idle_compaction',
): string | null {
  const ticket = sql.get<{ id: string }>('SELECT id FROM tickets WHERE conversation_id=?', [
    conversation_id,
  ]);
  if (ticket === undefined)
    return reason === 'idle_compaction' &&
      sql.get('SELECT 1 FROM ticket_conversations WHERE conversation_id=?', [conversation_id]) !==
        undefined
      ? 'worker_conversation_replaced'
      : null;
  return ticket_turn_refusal(sql, ticket.id, sender);
}

function ticket_turn_refusal(
  sql: ReadSql,
  ticket_id: string,
  sender: Principal | null,
): turns.TurnRefusal | null {
  const ticket = sql.get<{ stage: string; is_backlogged: number; workflow_json: string }>(
    'SELECT stage,is_backlogged,workflow_json FROM tickets WHERE id=?',
    [ticket_id],
  );
  if (ticket === undefined) return null;
  const workflow = JSON.parse(ticket.workflow_json) as TicketWorkflowDefinition;
  return turns.may_start_turn(
    {
      is_terminal: !!workflow.stages?.find((stage) => stage.id === ticket.stage)?.is_terminal,
      is_backlogged: !!ticket.is_backlogged,
      is_blocked: blocks.is_blocked(sql, ticket_id),
    },
    sender,
  );
}

/**
 * Refuse a message that the turn rule would drop, before home answers that it accepted it, so
 * the sender hears why. Delivery asks the rule again when the message leaves the queue.
 */
export function refuse_message_the_ticket_would_drop(
  sql: ReadSql,
  ticket_id: string,
  sender: Principal,
): void {
  const refusal = ticket_turn_refusal(sql, ticket_id, sender);
  if (refusal !== null)
    throw new PlannerError(
      'validation',
      `The message was not delivered: Ticket ${ticket_id} ${turns.TURN_REFUSAL_TEXT[refusal]}.`,
      { ticket_id, reason: refusal },
    );
}

export function write_ticket_last_chosen_configuration(
  tx: TransactionSql,
  id: string,
  o: {
    expected_conversation_id: string;
    model: string | null;
    reasoning_effort: string | null;
    now: number;
    employee_backend?: string | null;
  },
): boolean {
  load_ticket_for_write(tx, id);
  return !!tx.run(
    'UPDATE tickets SET employee_backend=COALESCE(?,employee_backend),employee_launch_model=?,employee_launch_reasoning_effort=?,updated_at=? WHERE id=? AND conversation_id=?',
    [
      o.employee_backend ?? null,
      o.model,
      o.reasoning_effort,
      o.now,
      id,
      o.expected_conversation_id,
    ],
  ).changes;
}
export function delete_ticket_records(
  tx: TransactionSql,
  id: string,
  o: {
    now: number;
    even_while_running?: boolean;
  },
): TicketDeletion {
  const t = tx.get<{
    title: string;
    manager_id: string | null;
  }>('SELECT title,manager_id FROM tickets WHERE id=?', [id]);
  if (!t) throw new PlannerError('not_found', 'ticket not found', { ticket_id: id });
  if (!o.even_while_running && step_attempts.read_open_attempt(tx, id)?.state === 'active')
    throw new PlannerError('already_running', 'ticket activity is still running', {
      ticket_id: id,
    });
  const rows = tx.all<{
    blocking_ticket_id: string;
    blocked_ticket_id: string;
  }>(
    'SELECT blocking_ticket_id,blocked_ticket_id FROM ticket_blocks WHERE blocking_ticket_id=? OR blocked_ticket_id=? ORDER BY blocking_ticket_id,blocked_ticket_id',
    [id, id],
  );
  const linked = [
    ...new Set(
      rows.map((r) => (r.blocking_ticket_id === id ? r.blocked_ticket_id : r.blocking_ticket_id)),
    ),
  ].sort();
  for (const r of rows) {
    tx.run('DELETE FROM ticket_blocks WHERE blocking_ticket_id=? AND blocked_ticket_id=?', [
      r.blocking_ticket_id,
      r.blocked_ticket_id,
    ]);
    if (r.blocking_ticket_id === id) blocks.touch_blocked_ticket(tx, r.blocked_ticket_id, o.now);
  }
  capture_gate(tx, { ticket_id: id, active: false, now: o.now });
  tx.run('DELETE FROM tickets WHERE id=?', [id]);
  forget_notification_subject(tx, 'ticket', id);
  return {
    ticket_id: id,
    title: t.title,
    manager_ids: t.manager_id === null ? [] : [t.manager_id],
    linked_ticket_ids: linked,
  };
}
export function delete_ticket(
  tx: TransactionSql,
  id: string,
  o: {
    principal: Principal;
    now: number;
    even_while_running?: boolean;
  },
): TicketDeletion {
  load_ticket_for_write(tx, id);
  return delete_ticket_records(tx, id, o);
}
export function ticket_record_sha256(sql: ReadSql, id: string): string {
  const row = sql.get<Record<string, unknown>>(
    `SELECT ${TICKET_STORED_COLUMNS.map((c) => 'tickets.' + c).join(',')},tickets.integrity_error_reason FROM tickets WHERE id=?`,
    [id],
  );
  if (!row) throw new PlannerError('not_found', 'ticket not found', { ticket_id: id });
  return createHash('sha256')
    .update(
      compact(
        Object.fromEntries(
          Object.keys(row)
            .sort()
            .map((k) => [k, row[k]]),
        ),
      ),
    )
    .digest('hex');
}
/**
 * Start the Ticket's queued Step Attempt when it passes the readiness check. The attempt becomes
 * active and names the opener that will carry it. Returns null when nothing starts.
 */
/**
 * The Ticket moves to another machine. Its conversation link and any open attempt end there. A
 * failed destination setup can leave no checkout, so the last published work is kept then.
 */
export function move_ticket(
  tx: TransactionSql,
  id: string,
  o: {
    machine_id: string;
    proof: { published_branch: string | null; published_revision: string | null };
    now: number;
  },
): void {
  const ticket = read_ticket(tx, id);
  const published =
    o.proof.published_revision === null && ticket_published(tx, id).published_revision != null
      ? ticket_published(tx, id)
      : o.proof;
  tx.run(
    'UPDATE tickets SET machine_id=?,locale=?,conversation_id=NULL,published_branch=?,published_revision=?,updated_at=? WHERE id=?',
    [
      o.machine_id,
      ticket_locale(o.machine_id),
      published.published_branch,
      published.published_revision,
      o.now,
      id,
    ],
  );
  if (ticket.step_attempt !== null)
    step_attempts.release_for_move(tx, id, ticket.step_attempt.attempt_id, o.now);
}
function ticket_published(
  sql: ReadSql,
  id: string,
): { published_branch: string | null; published_revision: string | null } {
  return sql.get('SELECT published_branch,published_revision FROM tickets WHERE id=?', [id])!;
}
/** A Manager's project decides its Tickets' project, so their reads change with it. */
export function touch_manager_tickets(tx: TransactionSql, manager_id: string, now: number): void {
  tx.run('UPDATE tickets SET updated_at=? WHERE manager_id=?', [now, manager_id]);
}
export function start_queued_step(
  tx: TransactionSql,
  id: string,
  o: {
    now: number;
    readiness_check: (
      sql: ReadSql,
      ticket: Ticket,
      options: {
        worker_type_definition: TicketWorkflowDefinition;
      },
    ) => boolean;
  },
): { ticket: Ticket; attempt_id: number; opener_message_id: string } | null {
  const t = load_ticket_for_write(tx, id);
  if (!o.readiness_check(tx, t, { worker_type_definition: t.workflow })) return null;
  if (t.workflow.stages[index(t.workflow, t.stage)]!.ownership_mode === null)
    throw new PlannerError('validation', 'a terminal stage has no worker step to start', {
      ticket_id: id,
      stage: t.stage,
    });
  const started = step_attempts.start_queued_attempt(tx, id, o.now);
  if (started === null) return null;
  return { ticket: load_ticket_for_write(tx, id), ...started };
}
const structural: Record<string, string> = {
  'unknown worker type': 'PlannerError: unknown worker type (worker_type)',
  'stage outside the linear order': 'PlannerError: stage outside the linear order (stage)',
  "ceiling outside the type's range": "PlannerError: ceiling outside the type's range (ceiling)",
  'ceiling holder does not exist': 'PlannerError: ceiling holder does not exist (ceiling_holder)',
  'a Ticket cannot hold its own ceiling':
    'PlannerError: a Ticket cannot hold its own ceiling (ceiling_holder)',
  'corrupt ticket field state': 'PlannerError: corrupt ticket field state (fields or proposal)',
};
/** A saved Ticket that no longer loads. It names the Ticket so a refusal can name it too. */
export class TicketIntegrityAuditFailure extends Error {
  readonly ticket_id: string;
  constructor(ticket_id: string, cause: unknown) {
    super(`ticket integrity audit failed: id=${ticket_id} reason=${String(cause)}`, { cause });
    this.ticket_id = ticket_id;
  }
}
/** Refuse when a saved Ticket no longer loads. */
export function audit_ticket_registry_integrity(sql: ReadSql): void {
  for (const row of sql.all<{ id: string }>('SELECT id FROM tickets ORDER BY id'))
    try {
      load_ticket_for_write(sql, row.id);
    } catch (error) {
      throw new TicketIntegrityAuditFailure(row.id, error);
    }
}
/** At startup: each Ticket whose stored integrity error is no longer the one it has now. */
export function changed_integrity_errors(
  sql: ReadSql,
): { ticket_id: string; reason: string | null }[] {
  const changed: { ticket_id: string; reason: string | null }[] = [];
  for (const row of sql.all<{ id: string; integrity_error_reason: string | null }>(
    'SELECT id,integrity_error_reason FROM tickets ORDER BY id',
  )) {
    let reason: string | null = null;
    try {
      // The backend is a launch choice, not structure: a launch refuses one this build lacks.
      load_ticket_for_write(sql, row.id, true);
    } catch (error) {
      reason =
        error instanceof PlannerError
          ? (structural[error.message] ?? 'PlannerError: invalid stored Ticket structure')
          : error instanceof SyntaxError
            ? 'JSONDecodeError: malformed stored JSON'
            : error instanceof TypeError
              ? 'TypeError: invalid stored Ticket member type'
              : 'ValueError: invalid stored Ticket member value';
    }
    if (row.integrity_error_reason !== reason) changed.push({ ticket_id: row.id, reason });
  }
  return changed;
}
export function record_integrity_error(
  tx: TransactionSql,
  id: string,
  o: { reason: string | null; now: number },
): void {
  tx.run('UPDATE tickets SET integrity_error_reason=? WHERE id=?', [o.reason, id]);
}
