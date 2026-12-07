import { isDeepStrictEqual } from 'node:util';
import { PlannerError } from '../core/contracts.ts';
import { is_record as record } from '../core/records.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type {
  CommandStageDeclaration,
  FieldDefinition,
  StageDefinition,
  WorkerProfile,
  WorkerTypeDefinition,
  TicketWorkflowDefinition,
} from './contracts.ts';
import { MAX_COMMAND_TEXT_LENGTH, MAX_COMMAND_TIME_LIMIT_SECONDS } from './contracts.ts';
import { MAX_NAME_LENGTH as MAX_CREDENTIAL_NAME_LENGTH } from '../credentials/configuration.ts';
import { validate_definition, workflow_manifest } from './registry.ts';
import { validate_workflow, validate_completion_stage } from '../tickets/logic/rules/workflow.ts';

const fail = (message: string, detail: Record<string, unknown> = {}): never => {
  throw new PlannerError('validation', message, detail);
};
function exact(value: unknown, keys: readonly string[], what: string): Record<string, unknown> {
  if (!record(value)) return fail(`${what} must be an object`, { allowed: keys });
  const missing = keys.filter((key) => !(key in value));
  const unknown = Object.keys(value).filter((key) => !keys.includes(key));
  if (missing.length || unknown.length)
    return fail(`${what} has missing or unknown keys`, { missing, unknown, allowed: keys });
  return value;
}
function text(value: unknown, what: string): string {
  if (typeof value !== 'string' || !value || value !== value.trim())
    return fail(`${what} must be non-empty text without surrounding whitespace`, {
      value: JSON.stringify(value) ?? String(value),
    });
  return value;
}
function command_declaration(raw: unknown, stage_id: unknown): CommandStageDeclaration {
  const p = exact(
    raw,
    ['text', 'time_limit_seconds', 'secret_names', 'safe_to_rerun'],
    'command stage declaration',
  );
  const command_text = text(p.text, 'command text');
  if (command_text.length > MAX_COMMAND_TEXT_LENGTH)
    return fail(
      `command text must be at most ${MAX_COMMAND_TEXT_LENGTH} characters; put the logic in a repository script`,
      { stage: stage_id },
    );
  const limit = p.time_limit_seconds;
  if (
    typeof limit !== 'number' ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > MAX_COMMAND_TIME_LIMIT_SECONDS
  )
    return fail(
      `command time_limit_seconds must be a whole number from 1 to ${MAX_COMMAND_TIME_LIMIT_SECONDS}`,
      { stage: stage_id },
    );
  if (!Array.isArray(p.secret_names)) return fail('command secret_names must be a list');
  const secret_names = p.secret_names.map((name) => text(name, 'command secret name'));
  if (secret_names.some((name) => name.length > MAX_CREDENTIAL_NAME_LENGTH))
    return fail(`a command secret name must be at most ${MAX_CREDENTIAL_NAME_LENGTH} characters`);
  if (new Set(secret_names).size !== secret_names.length)
    return fail('command secret names repeat', { stage: stage_id });
  if (typeof p.safe_to_rerun !== 'boolean')
    return fail('command safe_to_rerun must be a boolean', { stage: stage_id });
  return {
    text: command_text,
    time_limit_seconds: limit,
    secret_names,
    safe_to_rerun: p.safe_to_rerun,
  };
}
function stage(raw: unknown): StageDefinition {
  const command_stage = record(raw) && raw.ownership_mode === 'command';
  const payload = exact(
    record(raw) ? { instructions: '', ...raw } : raw,
    [
      'id',
      'label',
      'gating_field',
      'is_terminal',
      'ownership_mode',
      'instructions',
      ...(command_stage ? ['command'] : []),
    ],
    'stage',
  );
  if (typeof payload.instructions !== 'string') return fail('stage instructions must be text');
  const gating_field =
    payload.gating_field === null ? null : text(payload.gating_field, 'stage gating field');
  if (typeof payload.is_terminal !== 'boolean')
    return fail('stage is_terminal must be a boolean', { stage: payload.id });
  const ownership = payload.ownership_mode;
  if (ownership !== null && ownership !== 'agent' && ownership !== 'paired' && !command_stage)
    return fail('stage ownership_mode must be agent, paired, command, or null', {
      ownership_mode: JSON.stringify(ownership) ?? String(ownership),
    });
  return {
    id: text(payload.id, 'stage id'),
    label: text(payload.label, 'stage label'),
    gating_field,
    is_terminal: payload.is_terminal,
    ownership_mode: ownership as StageDefinition['ownership_mode'],
    instructions: payload.instructions,
    ...(command_stage ? { command: command_declaration(payload.command, payload.id) } : {}),
  };
}
function field(raw: unknown): FieldDefinition {
  const p = exact(raw, ['id', 'label'], 'field');
  return { id: text(p.id, 'field id'), label: text(p.label, 'field label') };
}
function profile(raw: unknown): WorkerProfile {
  const p = exact(
    raw,
    [
      'specialist_skill',
      'default_model',
      'default_reasoning_effort',
      'toolset_profile',
      'default_backend',
    ],
    'worker profile',
  );
  const reasoning =
    p.default_reasoning_effort === null
      ? null
      : text(p.default_reasoning_effort, 'reasoning effort');
  return {
    specialist_skill: text(p.specialist_skill, 'specialist skill'),
    default_model: text(p.default_model, 'default model'),
    default_reasoning_effort: reasoning,
    toolset_profile: text(p.toolset_profile, 'toolset profile'),
    default_backend: text(p.default_backend, 'default backend'),
  };
}
export function definition_to_json(definition: WorkerTypeDefinition): string {
  return JSON.stringify({
    worker_type: definition.worker_type,
    label: definition.label,
    guidance: definition.guidance,
    stages: definition.stages.map((s) => ({
      id: s.id,
      label: s.label,
      gating_field: s.gating_field,
      is_terminal: s.is_terminal,
      ownership_mode: s.ownership_mode,
      instructions: s.instructions,
      ...(s.command ? { command: s.command } : {}),
    })),
    fields: definition.fields.map((f) => ({ id: f.id, label: f.label })),
    profile: {
      specialist_skill: definition.worker_profile.specialist_skill,
      default_model: definition.worker_profile.default_model,
      default_reasoning_effort: definition.worker_profile.default_reasoning_effort,
      toolset_profile: definition.worker_profile.toolset_profile,
      default_backend: definition.worker_profile.default_backend,
    },
  });
}
export function definition_from_json(raw: string): WorkerTypeDefinition {
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    return fail('stored worker type is not valid JSON');
  }
  const p = exact(
    record(decoded) ? { guidance: '', ...decoded } : decoded,
    ['worker_type', 'label', 'stages', 'fields', 'profile', 'guidance'],
    'record',
  );
  if (typeof p.guidance !== 'string') return fail('workflow guidance must be text');
  if (!Array.isArray(p.stages) || !Array.isArray(p.fields))
    return fail('stored worker type has malformed stages or fields');
  return {
    worker_type: text(p.worker_type, 'worker type id'),
    label: text(p.label, 'label'),
    stages: p.stages.map(stage),
    fields: p.fields.map(field),
    worker_profile: profile(p.profile),
    guidance: p.guidance,
  };
}
export function worker_types_table_exists(sql: ReadSql): boolean {
  return (
    sql.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'worker_types'") !==
    undefined
  );
}
export function read_definitions(sql: ReadSql): WorkerTypeDefinition[] {
  return sql
    .all<{ definition_json: string }>(
      'SELECT definition_json FROM worker_types ORDER BY position, worker_type',
    )
    .map((row) => definition_from_json(row.definition_json));
}
export function read_definition(sql: ReadSql, worker_type: string): WorkerTypeDefinition {
  const row = sql.get<{ definition_json: string }>(
    'SELECT definition_json FROM worker_types WHERE worker_type = ?',
    [worker_type],
  );
  if (!row) throw new PlannerError('not_found', 'unknown worker type', { worker_type });
  return definition_from_json(row.definition_json);
}
export function write_definition(
  tx: TransactionSql,
  definition: WorkerTypeDefinition,
  now: number,
): void {
  validate_definition(
    definition,
    new Set(
      tx
        .all<{ skill_name: string }>('SELECT skill_name FROM managed_skills ORDER BY skill_name')
        .map((r) => r.skill_name),
    ),
  );
  validate_completion_stage(definition);
  const position = tx.get<{ next: number }>(
    'SELECT COALESCE(MAX(position), -1) + 1 AS next FROM worker_types',
  )!.next;
  tx.run(
    'INSERT INTO worker_types (worker_type, position, definition_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(worker_type) DO UPDATE SET definition_json = excluded.definition_json, updated_at = excluded.updated_at',
    [definition.worker_type, position, definition_to_json(definition), now],
  );
}
export function delete_definition(tx: TransactionSql, worker_type: string): void {
  read_definition(tx, worker_type);
  tx.run('DELETE FROM worker_types WHERE worker_type = ?', [worker_type]);
}
export function workflow_from_preset(definition: WorkerTypeDefinition): TicketWorkflowDefinition {
  return {
    label: definition.label,
    stages: definition.stages,
    fields: definition.fields,
    guidance: definition.guidance,
    specialist_skill: definition.worker_profile.specialist_skill,
  };
}
export function workflow_to_json(definition: TicketWorkflowDefinition): string {
  return JSON.stringify({
    label: definition.label,
    guidance: definition.guidance,
    stages: definition.stages,
    fields: definition.fields,
    specialist_skill: definition.specialist_skill,
  });
}
function workflow_from_dict(
  raw: unknown,
  saved: boolean,
  worker_type: string | null = null,
  profile: string | null = null,
): TicketWorkflowDefinition {
  const derived = [
    'worker_type',
    'advance',
    'ceiling_range',
    'default_ceiling',
    'worker_profile_id',
  ];
  const input =
    !saved && record(raw)
      ? Object.fromEntries(Object.entries(raw).filter(([key]) => !derived.includes(key)))
      : raw;
  if (!saved && record(raw)) {
    const allowed = ['label', 'guidance', 'stages', 'fields', ...derived];
    const unknown = Object.keys(raw).filter((key) => !allowed.includes(key));
    const missing = ['label', 'guidance', 'stages', 'fields'].filter((key) => !(key in raw));
    if (missing.length || unknown.length)
      fail('Ticket workflow has missing or unknown keys', { missing, unknown, allowed });
  }
  const p = exact(
    input,
    ['label', 'guidance', 'stages', 'fields', ...(saved ? ['specialist_skill'] : [])],
    'Ticket workflow',
  );
  if (typeof p.guidance !== 'string') return fail('workflow guidance must be text');
  if (!Array.isArray(p.stages) || !Array.isArray(p.fields))
    return fail('workflow stages and fields must be arrays');
  const specialist_skill =
    p.specialist_skill == null ? null : text(p.specialist_skill, 'specialist skill');
  if (saved && p.stages.some((s) => !record(s) || !('instructions' in s)))
    return fail('saved workflow stage lacks instructions');
  const result = {
    label: text(p.label, 'workflow label'),
    guidance: p.guidance,
    stages: p.stages.map(stage),
    fields: p.fields.map(field),
    specialist_skill,
  };
  validate_workflow(result);
  if (!saved) {
    validate_completion_stage(result);
    const manifest = workflow_manifest(result, worker_type, profile);
    if (record(raw))
      for (const key of derived) {
        if (key === 'worker_profile_id' && raw[key] === null) continue;
        if (key in raw && !isDeepStrictEqual(raw[key], manifest[key as keyof typeof manifest]))
          fail(`workflow ${key} does not match the created workflow`, {
            expected: manifest[key as keyof typeof manifest],
            found: raw[key],
          });
      }
  }
  return result;
}
export function custom_workflow_from_dict(
  raw: unknown,
  worker_type: string | null = null,
  profile: string | null = null,
): TicketWorkflowDefinition {
  return workflow_from_dict(raw, false, worker_type, profile);
}
export function workflow_from_json(raw: string): TicketWorkflowDefinition {
  let p: unknown;
  try {
    p = JSON.parse(raw);
  } catch {
    return fail('saved Ticket workflow is not valid JSON');
  }
  return workflow_from_dict(p, true);
}
export function workflow_from_row(row: { workflow_json: string }): TicketWorkflowDefinition {
  return workflow_from_json(row.workflow_json);
}
