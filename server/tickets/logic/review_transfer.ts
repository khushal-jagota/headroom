import type { Principal } from '../../core/contracts.ts';
import type { TicketImage } from '../data/images.ts';

export interface ReviewHandoff {
  actor: Principal;
  previous: Principal;
  next: Principal;
  proposal_id: number;
}

export function same_principal(a: Principal, b: Principal): boolean {
  return a.kind === b.kind && a.id === b.id;
}

/** A holder change while the same proposal is parked. */
export function review_handoff(
  before: TicketImage | null,
  after: TicketImage | null,
  actor: Principal | null,
): ReviewHandoff | null {
  if (
    actor === null ||
    before === null ||
    after === null ||
    before.pending_proposal === null ||
    before.pending_proposal !== after.pending_proposal ||
    before.ceiling_holder === after.ceiling_holder
  )
    return null;
  const previous = JSON.parse(before.ceiling_holder) as Principal;
  const next = JSON.parse(after.ceiling_holder) as Principal;
  if (same_principal(previous, next)) return null;
  return { actor, previous, next, proposal_id: after.proposal_id };
}
