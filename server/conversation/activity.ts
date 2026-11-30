/**
 * What a conversation's agent is doing now. This is the one answer to "is it working": the
 * server publishes it with each conversation's attention, and every screen draws it.
 */
export const CONVERSATION_ACTIVITIES = [
  'starting',
  'working',
  'waiting_for_you',
  'background',
  'idle',
  'failed',
] as const;
export type ConversationActivity = (typeof CONVERSATION_ACTIVITIES)[number];

export interface ConversationActivityFacts {
  /** A turn runs now. */
  readonly turn_running: boolean;
  /** The running turn asks the owner a question or for a permission. */
  readonly open_ask: boolean;
  /** A turn was reserved and has not started running yet. */
  readonly turn_starting: boolean;
  /** A background task outlives the turn that started it. */
  readonly live_background_task: boolean;
  /** The newest turn ended as failed, and no one acknowledged it. */
  readonly last_turn_failed: boolean;
}

export function conversation_activity(facts: ConversationActivityFacts): ConversationActivity {
  if (facts.turn_running) return facts.open_ask ? 'waiting_for_you' : 'working';
  if (facts.turn_starting) return 'starting';
  if (facts.live_background_task) return 'background';
  return facts.last_turn_failed ? 'failed' : 'idle';
}

/** The agent holds work: a screen shows it as busy. */
export function activity_holds_work(activity: ConversationActivity): boolean {
  return activity !== 'idle' && activity !== 'failed';
}
