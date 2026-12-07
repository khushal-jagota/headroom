/**
 * An attempt follows the turn that carries it. `turn_number` is the turn in the Ticket's
 * conversation that the attempt last saw start: the agent runner stamps it when a turn starts, and
 * the turn's end moves the attempt on. An attempt that no turn has started yet has none.
 */
import type { SchemaStepBody } from './contracts.ts';

export const attempt_turns_step: SchemaStepBody = {
  revision: 'ts_20261210_attempt_turns',
  apply(tx) {
    tx.run('ALTER TABLE ticket_step_attempts ADD COLUMN turn_number INTEGER');
  },
};
