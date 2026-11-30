/**
 * Every Ticket saves the backend, model and effort its next conversation starts with. Creation
 * has done so for a long time, but Tickets from before that have none, and three places fell
 * back to the Worker type's defaults for them. This step gives those Tickets their Worker type's
 * defaults once, so the fallback can go. A Ticket that has a model is not touched, so a second
 * run changes nothing.
 */
import type { SchemaStep } from './contracts.ts';

export const ticket_saved_choice_step: SchemaStep = {
  revision: 'ts_0023_ticket_saved_choice',
  previous_revision: 'ts_0022_cheap_readiness_scan',
  apply(tx) {
    tx.run(
      `UPDATE tickets SET
         employee_backend=(SELECT json_extract(w.definition_json,'$.profile.default_backend') FROM worker_types w WHERE w.worker_type=tickets.worker_type),
         employee_launch_reasoning_effort=(SELECT json_extract(w.definition_json,'$.profile.default_reasoning_effort') FROM worker_types w WHERE w.worker_type=tickets.worker_type),
         employee_launch_model=(SELECT json_extract(w.definition_json,'$.profile.default_model') FROM worker_types w WHERE w.worker_type=tickets.worker_type)
       WHERE employee_launch_model IS NULL
         AND EXISTS (SELECT 1 FROM worker_types w WHERE w.worker_type=tickets.worker_type
                     AND json_extract(w.definition_json,'$.profile.default_model') IS NOT NULL)`,
    );
  },
};
