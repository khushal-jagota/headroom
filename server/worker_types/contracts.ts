/** Immutable, validated workflow declarations. Runtime helpers do not modify these records. */
/**
 * An agent stage runs on its own. A paired stage is a discussion with a person that files after
 * agreement. A command stage is one shell command that Panels runs on the Ticket's machine: its
 * output is the stage's proposal.
 */
export type StageOwnershipMode = 'agent' | 'paired' | 'command';
/** What a command stage runs. A Ticket's workflow is fixed at creation, so this never changes. */
export interface CommandStageDeclaration {
  /** Shell command text. Keep it short: the logic lives in a repository script or a ready command. */
  readonly text: string;
  readonly time_limit_seconds: number;
  /** Names of the saved keys the command asks for at run time. Never a value. */
  readonly secret_names: readonly string[];
  /** An interrupted run starts again on its own. Off for a command that sends or deploys. */
  readonly safe_to_rerun: boolean;
}
/**
 * The longest time limit that machine code can keep: a Node timer holds at most 2^31 - 1 ms, about
 * 24 days. A longer limit would end early, and a huge one has no deadline date.
 */
export const MAX_COMMAND_TIME_LIMIT_SECONDS = Math.floor((2 ** 31 - 1) / 1000);
export const BRIEF_FIELD_ID = 'brief';
export const CONSEQUENCES_FIELD_ID = 'consequences';
export const NEEDS_BRIEF_STAGE_ID = 'needs_brief';
export const RETIRED_PLANNING_WORKER_TYPES: ReadonlySet<string> = new Set([
  'planning-day',
  'planning-midday-check',
  'planning-sprint',
]);
export const RETIRED_WORKER_TYPES: ReadonlySet<string> = new Set([
  ...RETIRED_PLANNING_WORKER_TYPES,
  'personal',
]);
export interface StageDefinition {
  readonly id: string;
  readonly label: string;
  readonly gating_field: string | null;
  readonly is_terminal: boolean;
  readonly ownership_mode: StageOwnershipMode | null;
  readonly instructions: string;
  /** Present on a command stage, and only there. */
  readonly command?: CommandStageDeclaration;
}
export interface FieldDefinition {
  readonly id: string;
  readonly label: string;
}
export interface WorkerProfile {
  readonly specialist_skill: string;
  readonly default_model: string;
  readonly default_reasoning_effort: string | null;
  readonly toolset_profile: string;
  readonly default_backend: string;
}
export interface WorkflowDefinition {
  readonly stages: readonly StageDefinition[];
  readonly fields: readonly FieldDefinition[];
  readonly label: string;
  readonly guidance: string;
}
export interface WorkerTypeDefinition extends WorkflowDefinition {
  readonly worker_type: string;
  readonly worker_profile: WorkerProfile;
}
export interface TicketWorkflowDefinition extends WorkflowDefinition {
  readonly specialist_skill: string | null;
}
export interface WorkflowManifest {
  worker_type: string | null;
  label: string;
  guidance: string;
  stages: StageDefinition[];
  fields: FieldDefinition[];
  advance: Record<string, string>;
  ceiling_range: string[];
  default_ceiling: string;
  worker_profile_id: string | null;
}
export interface WorkerTypeManifest extends WorkflowManifest {
  worker_type: string;
  worker_profile_id: string;
  creatable: boolean;
  default_backend: string;
  default_model: string;
  default_reasoning_effort: string | null;
}
export interface GuidanceFragment {
  target: string;
  text: string;
}
export interface GuidanceConversionReport {
  skill_sha256: string;
  body_sha256: string;
  fragments: GuidanceFragment[];
  preserved_body_bytes: number;
}
