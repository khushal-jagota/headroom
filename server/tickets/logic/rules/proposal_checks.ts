/**
 * Sync checks on a proposal body. The core does not interpret a body: each check is a pure
 * function of the Ticket and the body, and runs inside `apply(propose)` before anything is
 * filed. The first failure refuses the proposal with its reason, and nothing is written.
 *
 * The shape check that the Proposals work adds goes first in this list. Async checks are not
 * built yet.
 */
import { PlannerError } from '../../../core/contracts.ts';
import type { Ticket } from '../../contracts.ts';

export interface ProposalCheckInput {
  readonly ticket: Ticket;
  readonly field: string;
  readonly body: string;
}
/** A check returns the reason it refuses the body, or null. */
export type ProposalCheck = (input: ProposalCheckInput) => string | null;

const non_empty: ProposalCheck = ({ body }) => (body ? null : 'proposal body must be non-empty');

export const PROPOSAL_SYNC_CHECKS: readonly ProposalCheck[] = [non_empty];

export function run_proposal_checks(
  input: ProposalCheckInput,
  checks: readonly ProposalCheck[] = PROPOSAL_SYNC_CHECKS,
): void {
  for (const check of checks) {
    const reason = check(input);
    if (reason !== null)
      throw new PlannerError('validation', reason, {
        ticket_id: input.ticket.id,
        field: input.field,
      });
  }
}
