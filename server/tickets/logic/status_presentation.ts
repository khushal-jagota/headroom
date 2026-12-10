/** Shared human wording for the canonical Ticket status. */
export const WORKER_STATUS_LABEL = 'Agent owned';

// Older servers and protected decision receipts can still supply the former name.
export function isAgentOwnedStatus(status: string | null | undefined): boolean {
  return status === 'agent_owned' || status === 'agent';
}

export function ticketStatusLabel(status: string): string {
  if (isAgentOwnedStatus(status)) return WORKER_STATUS_LABEL;
  const text = String(status).replace(/_/g, ' ');
  return text ? text[0].toUpperCase() + text.slice(1) : '';
}

export type TicketStatus = 'awaiting_approval' | 'errored' | 'agent_owned' | 'blocked' | 'empty';
/**
 * The one derivation of a Ticket's status from its stored facts. Every reader calls it: the
 * Ticket read, the navigation record and notifications. A live blocker outranks a parked
 * proposal, which waits until the blockers are done. A parked proposal outranks an errored
 * Step Attempt.
 */
export function derive_ticket_status(facts: {
  has_pending_proposal: boolean;
  /** The state of the open Step Attempt, or null. */
  step_attempt_state: string | null;
  /** The current stage's ownership mode. A paired stage's waiting attempt is the person's. */
  stage_ownership_mode: string | null | undefined;
  has_live_blocker: boolean;
}): TicketStatus {
  if (facts.has_pending_proposal && !facts.has_live_blocker) return 'awaiting_approval';
  if (facts.step_attempt_state === 'errored') return 'errored';
  if (facts.step_attempt_state === 'active') return 'agent_owned';
  // A Worker whose turn ended without a proposal still owns its stage's work.
  if (facts.step_attempt_state === 'waiting' && facts.stage_ownership_mode !== 'paired')
    return 'agent_owned';
  if (facts.has_live_blocker) return 'blocked';
  return 'empty';
}

/** The groups a Ticket can stand in, in rank order. The server places each Ticket in one. */
export const TICKET_GROUPS = [
  'awaiting_approval',
  'awaiting_answer',
  'assigned',
  'awaiting_reply',
  'errored',
  'backlog',
  'agent',
  'status_awaiting_approval',
  'empty',
  'blocked',
  'done',
] as const;
export type TicketGroup = (typeof TICKET_GROUPS)[number];
export type AgentState = 'idle' | 'setting_up' | 'working' | 'running_command' | 'errored';
/** What the server decides about a Ticket. It goes out with every Ticket, and screens show it. */
export interface TicketPresentation {
  /** Where work lists place the Ticket. An unread message is a row mark there, never a group. */
  group: TicketGroup;
  awaiting_approval: boolean;
  awaiting_agent_approval: boolean;
  assigned: boolean;
  agent_state: AgentState;
}

/** Facts as a Ticket's record and its conversation's attention hold them. */
type Facts = Record<string, any>;
/** A Ticket is terminal at its workflow's last Stage. Old records only say `done`. */
export function ticketIsTerminal(value: Facts): boolean {
  return !!value.terminal || value.stage === 'done';
}
function ownerHolds(value: Facts): boolean {
  return value.ceiling_holder?.kind === 'owner' && value.ceiling_holder?.id === 'owner';
}
/**
 * The one rule for where a Ticket stands. `value` is the Ticket's navigation record and
 * `attention` its conversation's current facts (working, an unread message, a waiting ask, a
 * failed last turn), or null when nothing is known. Work lists leave out the unread-message
 * group: a message is a row mark there. Only the `needs` word uses it.
 *
 * A parked proposal places the Ticket by who holds it, ahead of a running or failed turn, so a
 * row moves once when its Worker files. A Ticket that is ready for its next step belongs to its
 * Worker: the wakeup system starts that step, so it never reads as Empty between Stages.
 */
export function ticket_group(
  value: Facts,
  attention: Facts | null,
  { lists }: { lists: boolean },
): TicketGroup {
  if ('integrity_error' in value) return 'errored';
  if (value.is_backlogged) return 'backlog';
  if (ticketIsTerminal(value)) return 'done';
  const parked = value.ticket_status === 'awaiting_approval';
  if (parked && ownerHolds(value)) return 'awaiting_approval';
  if (attention?.awaiting_answer) return 'awaiting_answer';
  if (!parked && value.stage_ownership === 'paired') return 'assigned';
  if (!lists && attention?.signal?.message_for_owner) return 'awaiting_reply';
  if (parked) return 'status_awaiting_approval';
  if (value.blocked) return 'blocked';
  if (agentState(value, attention) === 'errored') return 'errored';
  // The stage and the Ticket's status decide the group. What the Worker is doing does not.
  if (value.ticket_status === 'agent_owned') return 'agent';
  if (value.ticket_status === 'empty' && value.gating_field != null) return 'agent';
  return 'empty';
}
/** A command run and a live turn outrank Worker setup, and setup outranks every resting state. */
function agentState(value: Facts, attention: Facts | null): AgentState {
  if ('integrity_error' in value) return 'errored';
  // A command stage's step is its run: its attempt is active from the start to the result.
  if (value.stage_ownership === 'command' && value.ticket_status === 'agent_owned')
    return 'running_command';
  if (attention?.signal?.working) return 'working';
  if (value.worker_setup) return 'setting_up';
  if (value.ticket_status === 'errored') return 'errored';
  if (attention?.last_turn_failed && !ticketIsTerminal(value)) return 'errored';
  return 'idle';
}
/** A Manager's or the Chief's state, from its conversation's activity. */
export function supervisor_agent_state(
  activity: 'starting' | 'working' | 'waiting_for_you' | 'background' | 'idle' | 'failed',
): AgentState {
  if (activity === 'failed') return 'errored';
  return activity === 'idle' ? 'idle' : 'working';
}
/** What the server decides about a Ticket, sent with it to every screen. */
export function decide_ticket_presentation(
  value: Facts,
  attention: Facts | null,
): TicketPresentation {
  const waiting = !('integrity_error' in value) && !value.is_backlogged && !ticketIsTerminal(value);
  const parked = waiting && value.ticket_status === 'awaiting_approval';
  return {
    group: ticket_group(value, attention, { lists: true }),
    awaiting_approval: parked && ownerHolds(value),
    awaiting_agent_approval: parked && !ownerHolds(value),
    // The Stage is the owner's, unless an agent holds its proposal: then the group says so too.
    assigned: waiting && value.stage_ownership === 'paired' && !(parked && !ownerHolds(value)),
    agent_state: agentState(value, attention),
  };
}
