/**
 * What makes a workflow valid. The Ticket core owns this rule. Worker-type presets, defaults and
 * the creation inputs sit outside the core and call it; they know no stage rules of their own.
 */
import { PlannerError } from '../../../core/contracts.ts';
import type { WorkflowDefinition } from '../../../worker_types/contracts.ts';

export function validate_workflow(definition: WorkflowDefinition): void {
  const worker_type = definition.label;
  const fail = (message: string, detail: Record<string, unknown> = {}): never => {
    throw new PlannerError('validation', message, detail);
  };
  if (typeof definition.guidance !== 'string') fail('workflow guidance must be text');
  if (typeof definition.label !== 'string' || !definition.label.trim())
    fail('workflow label must be non-empty text');
  if (definition.stages.some((s) => typeof s.instructions !== 'string'))
    fail('stage instructions must be text');
  if (!definition.stages.length) fail('definition has no stages', { worker_type });
  if (!definition.fields.length) fail('definition has no fields', { worker_type });
  const seenStages = new Set<string>();
  for (const stage of definition.stages) {
    if (seenStages.has(stage.id)) fail('duplicate stage id', { worker_type, stage: stage.id });
    seenStages.add(stage.id);
  }
  const seenFields = new Set<string>();
  for (const field of definition.fields) {
    if (seenFields.has(field.id)) fail('duplicate field id', { worker_type, field: field.id });
    seenFields.add(field.id);
  }
  const first = definition.stages[0],
    last = definition.stages.at(-1)!;
  const briefStages = definition.stages.flatMap((s, i) => (s.id === 'needs_brief' ? [i] : []));
  const briefFields = definition.fields.flatMap((f, i) => (f.id === 'brief' ? [i] : []));
  if (
    (briefStages.length && (briefStages.length !== 1 || briefStages[0] !== 0)) ||
    (briefFields.length && (briefFields.length !== 1 || briefFields[0] !== 0)) ||
    !!briefStages.length !== !!briefFields.length ||
    (briefStages.length && first.gating_field !== 'brief')
  )
    fail('brief stage and field must be paired first', { worker_type });
  const terminals = definition.stages.filter((s) => s.is_terminal === true);
  if (terminals.length !== 1 || terminals[0] !== last)
    fail('linear order must have exactly one terminal', {
      worker_type,
      stage: terminals[0]?.id ?? last.id,
    });
  if (last.id !== 'done') fail('last stage must be done', { worker_type, last: last.id });
  for (const stage of definition.stages) {
    if (stage.id === 'cancelled')
      fail('cancelled is not a stage', { worker_type, stage: stage.id });
    if (stage.id === 'dropped') fail('dropped is not a stage', { worker_type, stage: 'dropped' });
  }
  for (const stage of definition.stages.slice(0, -1))
    if (stage.id === 'done') fail('done may not be a mid stage', { worker_type, stage: 'done' });
  if (last.gating_field !== null)
    fail('terminal stage may not gate a field', { worker_type, stage: 'done' });
  for (const stage of definition.stages) {
    if (!stage.is_terminal && stage.gating_field === null)
      fail('non-terminal stage must gate a field', { worker_type, stage: stage.id });
    if (!stage.is_terminal && stage.ownership_mode === null)
      fail('non-terminal stage must declare ownership', { worker_type, stage: stage.id });
    if (stage.is_terminal && stage.ownership_mode !== null)
      fail('terminal stage may not declare ownership', { worker_type, stage: stage.id });
    if (
      stage.ownership_mode !== null &&
      !['agent', 'paired', 'command'].includes(stage.ownership_mode)
    )
      fail('stage ownership must be a known mode', { worker_type, stage: stage.id });
    if ((stage.ownership_mode === 'command') !== (stage.command !== undefined))
      fail('a command stage, and only a command stage, declares its command', {
        worker_type,
        stage: stage.id,
      });
  }
  for (const stage of definition.stages)
    if (!stage.is_terminal && !seenFields.has(stage.gating_field!))
      fail('gating field references an undeclared field', {
        worker_type,
        stage: stage.id,
        gating_field: stage.gating_field,
      });
  const counts = new Map<string, number>();
  for (const stage of definition.stages)
    if (!stage.is_terminal && stage.gating_field !== null)
      counts.set(stage.gating_field, (counts.get(stage.gating_field) ?? 0) + 1);
  for (const stage of definition.stages)
    if (!stage.is_terminal && stage.gating_field !== null && counts.get(stage.gating_field)! > 1)
      fail('field gated by more than one stage', { worker_type, field: stage.gating_field });
  for (const field of definition.fields)
    if (!counts.get(field.id))
      fail('declared field is never gated', { worker_type, field: field.id });
}
export function validate_completion_stage(definition: WorkflowDefinition): void {
  const completion = definition.stages.find((stage) => stage.gating_field === 'consequences');
  if (
    completion &&
    (completion !== definition.stages.at(-2) || completion.ownership_mode !== 'agent')
  )
    throw new PlannerError('validation', 'Consequences must be the final agent stage before Done');
}
