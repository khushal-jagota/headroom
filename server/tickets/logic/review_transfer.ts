import type { Principal } from '../../core/contracts.ts';
import type { TicketWorkflowDefinition } from '../../worker_types/contracts.ts';
import { stage_is_beyond_ceiling } from './rules/review.ts';
import { stage_definition } from './rules/stages.ts';
import type { TicketImage } from '../data/images.ts';

export interface ReviewHandoff {
  actor: Principal;
  previous: Principal;
  next: Principal;
  stage_label: string;
}

export function same_principal(a: Principal, b: Principal): boolean {
  return a.kind === b.kind && a.id === b.id;
}

/** A review can move before a proposal arrives. A decision ends the old review. */
export function review_handoff(
  before: TicketImage | null,
  after: TicketImage | null,
  actor: Principal | null,
): ReviewHandoff | null {
  if (
    actor === null ||
    before === null ||
    after === null ||
    before.pending_proposal !== after.pending_proposal ||
    before.ceiling_holder === after.ceiling_holder
  )
    return null;
  const previous = JSON.parse(before.ceiling_holder) as Principal;
  const next = JSON.parse(after.ceiling_holder) as Principal;
  if (same_principal(previous, next)) return null;
  // The former holder expected the review at its ceiling, or at the current stage if already past it.
  const workflow = JSON.parse(before.workflow_json) as TicketWorkflowDefinition;
  const stage = stage_is_beyond_ceiling(before.stage, before.ceiling, workflow)
    ? before.stage
    : before.ceiling;
  const review = stage_definition(workflow, stage);
  if (review.is_terminal) return null;
  return { actor, previous, next, stage_label: review.label };
}
