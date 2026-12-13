/**
 * The ceiling: whether a proposal needs review and by whom, and what an approval sets next.
 *
 * A Ticket stores one ceiling (a stage) and one holder. A proposal below the ceiling
 * auto-accepts, and one at or beyond it waits for the holder. This file is the only reader of
 * the ceiling's place in the stage order, including its two special cases: the approvals of the
 * last stage before Done, and of Consequences just before it, need no onward ceiling. The
 * workflow build replaces this file if stages loop.
 */
import { PlannerError, type Principal } from '../../../core/contracts.ts';
import type { WorkflowDefinition } from '../../../worker_types/contracts.ts';
import { advance_target, gating_field, stage_definition, stage_index } from './stages.ts';

export function eligible_holder(
  p: Principal,
  manager_kind: string,
  manager_id: string | null,
): boolean {
  return (
    p.kind === 'owner' ||
    (manager_kind === 'chief' ? p.kind === 'chief' : p.kind === 'manager' && p.id === manager_id)
  );
}

function completion_follows(stage: string, definition: WorkflowDefinition): boolean {
  const target = advance_target(definition, stage);
  return target !== null && stage_definition(definition, target).is_terminal;
}
function consequences_follows(stage: string, definition: WorkflowDefinition): boolean {
  const target = advance_target(definition, stage);
  return (
    target !== null &&
    gating_field(definition, target) === 'consequences' &&
    completion_follows(target, definition)
  );
}

/** Does a proposal filed at `stage` need review, and by whom? Null: it auto-accepts. */
export function proposal_reviewer(o: {
  stage: string;
  ceiling: string;
  holder: Principal;
  workflow: WorkflowDefinition;
}): Principal | null {
  return stage_index(o.workflow, o.stage) >= stage_index(o.workflow, o.ceiling) ? o.holder : null;
}

/** An approval at `stage` may leave out the onward holder: the current holder carries on. */
export function approval_keeps_holder(stage: string, workflow: WorkflowDefinition): boolean {
  return completion_follows(stage, workflow) || consequences_follows(stage, workflow);
}

/** Read a requested ceiling: a stage id, or the field that gates it. */
export function resolve_ceiling(d: WorkflowDefinition, raw: string): string {
  if (d.stages.some((s) => s.id === raw)) return raw;
  const gate = d.stages.find((s) => s.gating_field === raw);
  if (gate) return gate.id;
  throw new PlannerError('scope_invalid', 'unknown ceiling', { ceiling: raw });
}

function parse_next_ceiling(
  raw: string | null,
  workflow: WorkflowDefinition,
  current_stage: string,
): string | null {
  if (approval_keeps_holder(current_stage, workflow)) {
    const target = advance_target(workflow, current_stage)!;
    if (raw === null || raw === 'none' || raw === target) return target;
    if (raw === 'done' && completion_follows(current_stage, workflow)) return target;
    if (completion_follows(current_stage, workflow))
      throw new PlannerError('scope_invalid', 'final approval authorizes completion through Done');
  }
  if (raw === null || raw === 'none') return raw;
  try {
    return resolve_ceiling(workflow, raw);
  } catch (error) {
    if (!(error instanceof PlannerError)) throw error;
    throw new PlannerError('scope_invalid', 'unknown next_ceiling', { next_ceiling: raw });
  }
}

/**
 * The ceiling and holder that approving the proposal at `stage` sets. `next_ceiling` is what the
 * approver asked for: a stage, its field, `none` for the next stage, or null.
 */
export function approval_onward(o: {
  stage: string;
  holder: Principal;
  next_ceiling: string | null;
  next_holder: Principal | null;
  workflow: WorkflowDefinition;
}): { ceiling: string; ceiling_holder: Principal } {
  const d = o.workflow;
  const target = advance_target(d, o.stage);
  if (target === null) throw new PlannerError('validation', 'stage has no advance target');
  const requested = parse_next_ceiling(o.next_ceiling, d, o.stage);
  let ceiling: string;
  if (stage_definition(d, target).is_terminal) ceiling = target;
  else if (requested === null)
    throw new PlannerError('scope_missing', 'accept requires the onward ceiling', {
      missing: ['next_ceiling'],
    });
  else if (requested === 'none') ceiling = target;
  else if (!d.stages.some((s) => s.id === requested))
    throw new PlannerError('scope_invalid', 'unknown next_ceiling', { next_ceiling: requested });
  else if (stage_index(d, requested) < stage_index(d, target))
    throw new PlannerError('scope_invalid', 'next_ceiling must be at or beyond the new stage', {
      next_ceiling: requested,
      new_stage: target,
    });
  else ceiling = requested;
  const ceiling_holder = o.next_holder ?? (approval_keeps_holder(o.stage, d) ? o.holder : null);
  if (ceiling_holder === null)
    throw new PlannerError('scope_missing', 'approval requires the holder for the next ceiling', {
      missing: ['next_holder'],
    });
  return { ceiling, ceiling_holder };
}

/** The ceiling an edit sets. A pending proposal cannot be waved past by a ceiling edit. */
export function edited_ceiling(o: {
  ticket_id: string;
  stage: string;
  ceiling: string;
  has_pending_proposal: boolean;
  requested: string;
  workflow: WorkflowDefinition;
}): string {
  const d = o.workflow;
  const ceiling = resolve_ceiling(d, o.requested);
  if (
    o.has_pending_proposal &&
    stage_index(d, ceiling) > Math.max(stage_index(d, o.stage), stage_index(d, o.ceiling))
  )
    throw new PlannerError(
      'validation',
      'a proposal is pending; use explicit accept to raise the ceiling past its stage',
      { ticket_id: o.ticket_id },
    );
  return ceiling;
}

export function default_ceiling(d: WorkflowDefinition): string {
  return d.stages[0]!.id;
}

/** A stage beyond the ceiling has passed its review point. */
export function stage_is_beyond_ceiling(
  stage: string,
  ceiling: string,
  workflow: WorkflowDefinition,
): boolean {
  return stage_index(workflow, stage) > stage_index(workflow, ceiling);
}

export function validate_ticket_position(
  d: WorkflowDefinition,
  stage: string,
  ceiling: string,
  allow_historical_terminal_ceiling = false,
): void {
  const s = stage_definition(d, stage);
  if (s.is_terminal && (allow_historical_terminal_ceiling || ceiling === stage)) return;
  if (!d.stages.some((s) => s.id === ceiling))
    throw new PlannerError('scope_invalid', "ceiling outside the type's range", {
      workflow: d.label,
      ceiling,
    });
}
