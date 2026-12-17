import type { ReadSql } from '../../core/database/contracts.ts';
import { is_complete_attention } from '../../conversation/publication/attention_shape.ts';
import type {
  LifecycleSummary,
  PendingAsk,
  CurrentAttentionKnowledge,
} from '../../../web/src/lib/navigation/contracts.ts';
import { PENDING_ASK_MAXIMUM_BYTES, RECAP_PREVIEW_CHARACTERS } from './derivation_configuration.ts';
import { digest } from '../logic/json.ts';
import { PlannerError } from '../../core/contracts.ts';
import { decode_snapshot } from '../../credentials/requests/logic/validation.ts';
export type Row = Record<string, any>;
export interface WorkflowStage {
  id: string;
  label: string;
  gating_field: string | null;
  is_terminal: boolean;
  ownership_mode: string | null;
}
export interface Workflow {
  label: string;
  stages: WorkflowStage[];
}
export interface DerivationContext {
  workflows: Map<string, Workflow>;
  ticketOwners?: Map<string, Map<string, Row>>;
}
export const newDerivationContext = (): DerivationContext => ({ workflows: new Map() });
export function hasColumn(sql: ReadSql, table: string, column: string): boolean {
  return !!sql.get('SELECT 1 FROM pragma_table_info(?) WHERE name=?', [table, column]);
}
export function recapPreview(recap: string): string {
  const compact = recap.trim().split(/\s+/u).join(' ');
  const points = [...compact];
  return points.length <= RECAP_PREVIEW_CHARACTERS
    ? compact
    : points
        .slice(0, RECAP_PREVIEW_CHARACTERS - 1)
        .join('')
        .trimEnd() + '…';
}
export function storedWorkflow(raw: string, context: DerivationContext): Workflow {
  const saved = context.workflows.get(raw);
  if (saved) return saved;
  const parsed = JSON.parse(raw) as Workflow;
  if (!parsed || typeof parsed.label !== 'string' || !Array.isArray(parsed.stages))
    throw new Error('saved Ticket workflow is malformed');
  for (const stage of parsed.stages) {
    if (
      typeof stage.id !== 'string' ||
      typeof stage.label !== 'string' ||
      typeof stage.is_terminal !== 'boolean' ||
      (stage.gating_field !== null && typeof stage.gating_field !== 'string') ||
      (stage.ownership_mode !== null &&
        !['worker', 'user', 'paired'].includes(stage.ownership_mode))
    )
      throw new Error('saved Ticket workflow stage is malformed');
  }
  context.workflows.set(raw, parsed);
  return parsed;
}
export function proposal(raw: string | null): Row | null {
  if (raw === null) return null;
  const value = JSON.parse(raw);
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(',') !== 'body,created_at,field,proposed_by' ||
    ['field', 'body', 'proposed_by'].some((key) => typeof value[key] !== 'string') ||
    !Number.isInteger(value.created_at)
  )
    throw new PlannerError('validation', 'corrupt ticket field state');
  return value;
}
const SAFE_REASONS = new Set([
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
  'TicketIntegrityError: structural fault reason unavailable',
]);
export const safeReason = (reason: string): string =>
  SAFE_REASONS.has(reason) ? reason : 'TicketIntegrityError: structural fault reason unavailable';
export function lifecycleSummary(sql: ReadSql, id: string): LifecycleSummary {
  const latest = sql.get<{ identity: string; turn_number: number; status: string }>(
    "SELECT identity,turn_number,status FROM conversation_lifecycle_facts INDEXED BY navigation_lifecycle_latest_turn WHERE conversation_id=? AND kind='turn' ORDER BY turn_number DESC,identity DESC LIMIT 1",
    [id],
  );
  const rows = sql.all<{ kind: string; status: string; count: number }>(
    "SELECT kind,status,COUNT(*) AS count FROM conversation_lifecycle_facts INDEXED BY navigation_lifecycle_unresolved WHERE conversation_id=? AND ((kind='turn' AND status IN ('intent','running')) OR (kind='request' AND status IN ('pending','answering')) OR (kind='attempt' AND status IN ('intent','unknown'))) GROUP BY kind,status",
    [id],
  );
  const count = (kind: string, status: string) =>
    rows.find((row) => row.kind === kind && row.status === status)?.count ?? 0;
  return {
    latest_turn: latest ?? null,
    turn_status_counts: { intent: count('turn', 'intent'), running: count('turn', 'running') },
    request_status_counts: {
      pending: count('request', 'pending'),
      answering: count('request', 'answering'),
    },
    attempt_status_counts: {
      intent: count('attempt', 'intent'),
      unknown: count('attempt', 'unknown'),
    },
  };
}
export function currentAttention(sql: ReadSql, id: string): CurrentAttentionKnowledge {
  const row = sql.get<Row>(
    'SELECT p.runtime_epoch,p.conversation_revision,p.attention,i.runtime_epoch AS installed_epoch,i.installation_id,i.scope FROM navigation_signal_publications p JOIN navigation_signal_installation i ON i.singleton=1 WHERE p.conversation_id=?',
    [id],
  );
  if (
    !row ||
    row.attention === null ||
    row.runtime_epoch !== row.installed_epoch ||
    !row.runtime_epoch ||
    !row.installation_id ||
    !row.scope
  )
    throw new Error('Signal attention lacks current complete coverage');
  if (!/^(0|[1-9][0-9]*)$/.test(row.conversation_revision))
    throw new Error('revision must be a canonical decimal string');
  const current = JSON.parse(row.attention);
  if (!is_complete_attention(current))
    throw new Error('Signal attention requires exact complete facts');
  return {
    current,
    durable: {
      message_for_owner: current.signal.message_for_owner,
      last_turn_failed: current.last_turn_failed,
    },
  };
}

interface WaitingAsk {
  identity: string;
  created_at: number;
  body: PendingAsk | null;
}

/** The open turn takes priority over an older key request. Only the body has a size limit. */
export function pendingAsk(sql: ReadSql, id: string): WaitingAsk | null {
  const ask = openTurnAsk(sql, id) ?? pendingCredentialAsk(sql, id);
  if (ask && Buffer.byteLength(JSON.stringify(ask.body)) > PENDING_ASK_MAXIMUM_BYTES)
    ask.body = null;
  return ask;
}

function pendingCredentialAsk(sql: ReadSql, id: string): WaitingAsk | null {
  if (
    sql.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='credential_requests'") ===
    undefined
  )
    return null;
  const row = sql.get<{ body: string; created_at: number }>(
    "SELECT body,created_at FROM credential_requests WHERE conversation_id=? AND json_extract(body,'$.state')='pending' ORDER BY created_at,request_id LIMIT 1",
    [id],
  );
  if (!row) return null;
  const request = decode_snapshot(JSON.parse(row.body));
  return {
    identity: digest([id, 'credential_request', request.request_id]),
    created_at: row.created_at,
    body: { kind: 'credential_request', request },
  };
}

/**
 * The newest question or permission ask, as `latest_ask_at` reads it, while it is still open:
 * its turn has not ended and it was not answered. A key request also awaits an answer and
 * outlives its turn, so the waiting attention alone does not say that this ask still waits.
 */
function openTurnAsk(sql: ReadSql, id: string): WaitingAsk | null {
  const event = sql.get<{ sequence: number; kind: string; payload: string; created_at: number }>(
    "SELECT sequence,kind,payload,created_at FROM conversation_events WHERE conversation_id=? AND kind IN ('permission_asked','user_input_requested') ORDER BY sequence DESC LIMIT 1",
    [id],
  );
  if (!event) return null;
  const stored = JSON.parse(event.payload);
  const [answered, identity, value] =
    event.kind === 'permission_asked'
      ? ['permission_answered', '$.ask_id', stored.ask_id]
      : ['user_input_answered', '$.request_id', stored.request_id];
  // A refused answer leaves the ask waiting; an answer with no fate is an applied one. This
  // reads the events after the ask, which is only while the conversation awaits an answer.
  const closed = sql.get(
    "SELECT 1 FROM conversation_events WHERE conversation_id=? AND sequence>? AND (kind='turn_ended' OR (kind=? AND json_extract(payload,?)=? AND COALESCE(json_extract(payload,'$.fate'),'applied')<>'refused')) LIMIT 1",
    [id, event.sequence, answered, identity, value],
  );
  if (closed) return null;
  const ask: PendingAsk =
    event.kind === 'permission_asked'
      ? {
          kind: 'permission',
          ask_id: stored.ask_id,
          title: stored.title,
          detail: stored.detail ?? null,
          options: stored.options.map((option: Row) => ({
            option_id: option.option_id,
            label: option.label,
            option_kind: option.option_kind,
          })),
        }
      : {
          kind: 'user_input',
          request_id: stored.request_id,
          questions: stored.questions.map((question: Row) => ({
            question_id: question.question_id,
            header: question.header,
            question: question.question,
            options: question.options.map((option: Row) => ({
              label: option.label,
              description: option.description,
            })),
            multi_select: question.multi_select,
            allow_other: question.allow_other,
          })),
        };
  return {
    identity: digest([id, event.kind, event.sequence]),
    created_at: event.created_at,
    body: ask,
  };
}
