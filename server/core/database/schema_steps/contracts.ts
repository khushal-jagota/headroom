import { ticket_sources_step } from './ts_20261221_ticket_sources.ts';
/** TypeScript schema steps: an ordered chain on top of the frozen Python baseline. */
import { open_backend_keys_step } from './ts_0001_open_backend_keys.ts';
import { project_repository_step } from './ts_0002_project_repository.ts';
import { ticket_worker_setups_step } from './ts_0003_ticket_worker_setups.ts';
import { drop_ideas_step } from './ts_0004_drop_ideas.ts';
import { client_versions_step } from './ts_0005_client_versions.ts';
import { machine_backend_state_step } from './ts_0007_machine_backend_state.ts';
import { server_link_step } from './ts_0006_server_link.ts';
import { conversation_machine_step } from './ts_0008_conversation_machine.ts';
import { work_moves_step } from './ts_0009_work_moves.ts';
import { answer_receipt_index_step } from './ts_0010_answer_receipt_index.ts';
import { remove_tickets_blocks_step } from './ts_0011_remove_tickets_blocks.ts';
import { empty_attachments_step } from './ts_0012_empty_attachments.ts';
import { owner_send_receipts_step } from './ts_0013_owner_send_receipts.ts';
import { work_move_operations_step } from './ts_0014_work_move_operations.ts';
import { owner_time_zone_step } from './ts_0015_owner_time_zone.ts';
import { recipient_deliveries_step } from './ts_0017_recipient_deliveries.ts';
import { agent_message_acceptances_step } from './ts_0016_agent_message_acceptances.ts';
import { backup_failed_preference_step } from './ts_0018_backup_failed_preference.ts';
import { live_activities_step } from './ts_0019_live_activities.ts';
import { credential_fields_step } from './ts_0020_credential_fields.ts';
import { fast_start_step } from './ts_0021_fast_start.ts';
import { cheap_readiness_scan_step } from './ts_0022_cheap_readiness_scan.ts';
import { worker_step_owner_step } from './ts_0023_worker_step_owner.ts';
import { backend_card_reads_step } from './ts_0024_backend_card_reads.ts';
import { machine_names_step } from './ts_0025_machine_names.ts';
import { ticket_saved_choice_step } from './ts_0026_ticket_saved_choice.ts';
import { ticket_starting_branch_step } from './ts_20261202_ticket_starting_branch.ts';
import { review_skips_step } from './ts_20261203_review_skips.ts';
import { remove_workspace_grants_step } from './ts_20261203_remove_workspace_grants.ts';
import { dataset_reports_every_step } from './ts_0027_dataset_reports_every.ts';
import { recap_requests_step } from './ts_20261203_recap_requests.ts';
import { manager_order_step } from './ts_20261203_manager_order.ts';
import { agent_reset_ownership_step } from './ts_20261202_agent_reset_ownership.ts';
import { retire_goals_step } from './ts_20261203_retire_goals.ts';

import { review_activity_lifecycle_step } from './ts_20261203_review_activity_lifecycle.ts';
import { step_attempts_step } from './ts_20261206_step_attempts.ts';
import { proposal_id_step } from './ts_20261207_proposal_id.ts';
import { needs_step } from './ts_20261208_needs.ts';
import { step_needs_step } from './ts_20261209_step_needs.ts';
import { attempt_turns_step } from './ts_20261210_attempt_turns.ts';
import { attempt_resumes_step } from './ts_20261211_attempt_resumes.ts';
import { memory_notices_step } from './ts_20261212_memory_notices.ts';
import { retire_ticket_triggers_step } from './ts_20261213_retire_ticket_triggers.ts';
import { notice_keys_step } from './ts_20261214_notice_keys.ts';
import { conversation_message_search_step } from './ts_20261215_conversation_message_search.ts';
import { completion_notices_step } from './ts_20261216_completion_notices.ts';
import { manager_terms_step } from './ts_20261217_manager_terms.ts';
import { manager_ids_step } from './ts_20261218_manager_ids.ts';
import { interrupted_resume_attempt_step } from './ts_20261219_interrupted_resume_attempt.ts';
import { turn_cancellations_step } from './ts_20261219_turn_cancellations.ts';
import { native_timer_slots_step } from './ts_20261220_native_timer_slots.ts';
import { work_turn_dates_step } from './ts_20261222_work_turn_dates.ts';
import { simulator_keys_step } from './ts_20261224_simulator_keys.ts';
import { conversation_events_step } from './ts_20261225_conversation_events.ts';
import { conversation_facts_step } from './ts_20261226_conversation_facts.ts';
import { project_colour_step } from './ts_20261227_project_colour.ts';
import { ticket_finish_step } from './ts_20261231_ticket_finish.ts';
import { ticket_done_at_step } from './ts_20261230_ticket_done_at.ts';
import { manager_colour_step } from './ts_20261229_manager_colour.ts';
import { manager_avatar_step } from './ts_20261228_manager_avatar.ts';
import { dangerous_mode_step } from './ts_20261223_dangerous_mode.ts';

/** One statement at a time, through the same statement allowlist as the write door. */
export interface SchemaTransaction {
  run(sql: string): void;
}

/** Data changes can read their stopped database and define migration-local transformations. */
export interface SchemaDataAccess {
  all<Row>(sql: string): Row[];
  text_function(name: string, transform: (value: string) => string): void;
}

/** What an author writes. The chain adds the link to the step before it. */
export interface SchemaStepBody {
  /** The new alembic_version value, unique and unnumbered, e.g. 'ts_20261202_dataset_reports_every'. */
  readonly revision: string;
  /** Synchronous schema and data changes. */
  apply(transaction: SchemaTransaction, data?: SchemaDataAccess): void;
}

export interface SchemaStep extends SchemaStepBody {
  /** Must equal the database's alembic_version when this step starts. Set by `link_schema_steps`. */
  readonly previous_revision: string;
}

/**
 * Link each step to the one before it. Order is list order, so two branches that add a step
 * never write the same predecessor. The first step names the baseline itself.
 */
export function link_schema_steps(
  first: SchemaStep,
  rest: readonly SchemaStepBody[],
): readonly SchemaStep[] {
  const steps: SchemaStep[] = [first];
  for (const body of rest)
    steps.push({
      revision: body.revision,
      previous_revision: steps.at(-1)!.revision,
      apply: body.apply,
    });
  return steps;
}

export interface SchemaStepOutcome {
  readonly from_revision: string;
  readonly to_revision: string;
  readonly applied: readonly string[];
}

/**
 * The release's chain, oldest first. To add a step, append it at the end. Do not number it and
 * do not write its predecessor.
 */
export const SCHEMA_STEPS: readonly SchemaStep[] = link_schema_steps(open_backend_keys_step, [
  project_repository_step,
  ticket_worker_setups_step,
  drop_ideas_step,
  client_versions_step,
  server_link_step,
  machine_backend_state_step,
  conversation_machine_step,
  work_moves_step,
  answer_receipt_index_step,
  remove_tickets_blocks_step,
  empty_attachments_step,
  owner_send_receipts_step,
  work_move_operations_step,
  owner_time_zone_step,
  agent_message_acceptances_step,
  recipient_deliveries_step,
  backup_failed_preference_step,
  live_activities_step,
  credential_fields_step,
  fast_start_step,
  cheap_readiness_scan_step,
  worker_step_owner_step,
  backend_card_reads_step,
  machine_names_step,
  ticket_saved_choice_step,
  dataset_reports_every_step,
  ticket_starting_branch_step,
  agent_reset_ownership_step,
  manager_order_step,
  review_skips_step,
  review_activity_lifecycle_step,
  retire_goals_step,
  remove_workspace_grants_step,
  recap_requests_step,
  step_attempts_step,
  proposal_id_step,
  needs_step,
  step_needs_step,
  attempt_turns_step,
  attempt_resumes_step,
  memory_notices_step,
  retire_ticket_triggers_step,
  notice_keys_step,
  conversation_message_search_step,
  completion_notices_step,
  manager_terms_step,
  manager_ids_step,
  interrupted_resume_attempt_step,
  turn_cancellations_step,
  native_timer_slots_step,
  ticket_sources_step,
  work_turn_dates_step,
  dangerous_mode_step,
  simulator_keys_step,
  conversation_events_step,
  conversation_facts_step,
  project_colour_step,
  manager_avatar_step,
  manager_colour_step,
  ticket_done_at_step,
  ticket_finish_step,
]);

/** The steps a database at `current` still needs to reach `head`. */
export function select_schema_steps(
  steps: readonly SchemaStep[],
  current: string,
  head: string,
): readonly SchemaStep[] {
  if (steps.length > 0 && steps.at(-1)!.revision !== head)
    throw new Error(`The schema step chain does not end at ${head}`);
  if (current === head) return [];
  const start = steps.findIndex((step) => step.previous_revision === current);
  if (start < 0)
    throw new Error(
      `The database's schema revision ${current} is not on this release's schema step chain`,
    );
  return steps.slice(start);
}

/** Revisions are unique, each step follows the one before, and the chain starts at the baseline. */
export function validate_schema_step_chain(
  steps: readonly SchemaStep[],
  baseline_revision: string,
): void {
  const seen = new Set<string>([baseline_revision]);
  let previous = baseline_revision;
  for (const step of steps) {
    if (step.previous_revision !== previous)
      throw new Error(
        `Schema step ${step.revision} follows ${step.previous_revision}, not ${previous}`,
      );
    if (seen.has(step.revision))
      throw new Error(`Schema step revision ${step.revision} is not unique`);
    seen.add(step.revision);
    previous = step.revision;
  }
}
