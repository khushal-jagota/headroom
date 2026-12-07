/** The stage order of a Ticket's workflow and the facts of each stage. */
import { PlannerError } from '../../../core/contracts.ts';
import type { WorkflowDefinition } from '../../../worker_types/contracts.ts';
export function stage_definition(definition: WorkflowDefinition, stage: string) {
  const value = definition.stages.find((s) => s.id === stage);
  if (!value) throw new PlannerError('validation', 'stage outside the linear order', { stage });
  return value;
}
export function stage_index(definition: WorkflowDefinition, stage: string): number {
  stage_definition(definition, stage);
  return definition.stages.findIndex((s) => s.id === stage);
}
export function gating_field(definition: WorkflowDefinition, stage: string) {
  return stage_definition(definition, stage).gating_field;
}
export function advance_target(definition: WorkflowDefinition, stage: string): string | null {
  if (stage_definition(definition, stage).is_terminal) return null;
  const index = stage_index(definition, stage);
  return definition.stages[index + 1]?.id ?? null;
}
export function field_is_passed(
  field: string,
  stage: string,
  {
    worker_type_definition: d,
  }: {
    worker_type_definition: WorkflowDefinition;
  },
): boolean {
  const gate = d.stages.find((s) => s.gating_field === field);
  if (!gate) throw new PlannerError('validation', 'field gates no stage', { field });
  return stage_index(d, stage) > stage_index(d, gate.id);
}
export function stage_ownership_mode(
  stage: string,
  {
    worker_type_definition: d,
  }: {
    worker_type_definition: WorkflowDefinition;
  },
) {
  const s = stage_definition(d, stage);
  if (s.is_terminal) return null;
  if (s.ownership_mode === null)
    throw new PlannerError('validation', 'non-terminal stage has no ownership mode', { stage });
  return s.ownership_mode;
}
