/**
 * Blocker rules. A Ticket waits while any Ticket that blocks it is not Done. A Ticket cannot
 * block itself, and live blocks never form a cycle.
 */
import { PlannerError } from '../../../core/contracts.ts';

/** A blocker counts only while it is not Done. */
export function blocker_is_live(blocker_stage: string): boolean {
  return blocker_stage !== 'done';
}

/**
 * Would a live block from `blocking` onto `blocked` close a cycle? `live_blocked_by` names the
 * Tickets that a Ticket blocks through live blocks.
 */
export function would_close_cycle(
  blocking: string,
  blocked: string,
  live_blocked_by: (ticket_id: string) => readonly string[],
): boolean {
  const queue = [blocked],
    seen = new Set(queue);
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i]!;
    if (id === blocking) return true;
    for (const next of live_blocked_by(id))
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
  }
  return false;
}

export function check_new_block(blocking: string, blocked: string): void {
  if (blocking === blocked)
    throw new PlannerError('ticket_block_invalid', 'a ticket cannot block itself', {
      blocking_ticket_id: blocking,
      blocked_ticket_id: blocked,
    });
}
