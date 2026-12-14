/** What Worker, Chief and Manager conversations start with, around the choice `run_choice.ts` owns. */
import type { RunChoice } from '../../conversation/logic/run_choice.ts';
import { ConversationRoleMaterials, FLOOR_DEFAULT_ACCESS } from '../../conversation/contracts.ts';
import type { ConversationAccess, WorkspacePathPolicy } from '../../conversation/contracts.ts';
import { RECAP_MAX_CHARS } from '../../tickets/logic/recap.ts';
const ROLE_DIRECTIVE_PREFIX =
  'Start with the `panels` skill. It explains the system and is necessary, then drill through to your identity through the skills layers.';
export const WORKER_ROLE_TEXT =
  'You are the Ticket Worker. The full skills, workflow and Brief supplied here count as their kickoff reads. ' +
  'Follow all instructions. The saved guide wins conflicts. Read any missing skills and Ticket fields in full. ' +
  'Inspect relevant docs, source and tests together. Reuse findings across stages. ' +
  'Every call resends context. Batch independent work, limit command output and wait for checks. Inspect results before reporting. ' +
  'For slow commands request a long initial wait. Avoid polling. If a check fails, separate the task from unrelated failures before investigating them. ' +
  'Preserve every check and gate. Keep proposals concise with specific evidence. ' +
  `Run panels ticket propose --stage <stage> and panels recap (max ${RECAP_MAX_CHARS} characters) together. Do not repeat proposals in chat.`;
function repositories_text(shared_workspace_folder: string): string {
  return shared_workspace_folder ? ` The repositories are under ${shared_workspace_folder}.` : '';
}
function home_folder_text(shared_workspace_folder: string): string {
  return (
    " Your start folder is your own. Use it to keep things for yourself: notes, scratch files, and rules you want to remember. Don't copy what is already recorded in Tickets or elsewhere in Panels." +
    repositories_text(shared_workspace_folder)
  );
}
export function chief_role_text(shared_workspace_folder: string): string {
  return (
    `${ROLE_DIRECTIVE_PREFIX} You are a chief of staff.` + home_folder_text(shared_workspace_folder)
  );
}
export function manager_role_text(shared_workspace_folder: string): string {
  return `${ROLE_DIRECTIVE_PREFIX} You are a Manager.${repositories_text(shared_workspace_folder)}`;
}
export interface ConversationStartValues extends RunChoice {
  role_materials: ConversationRoleMaterials;
  workspace_folder: string;
  access: ConversationAccess;
  workspace_path_policy: WorkspacePathPolicy;
  /** The machine whose code runs the new conversation. */
  machine_id: string;
}
export function worker_conversation_role_materials(ticket_id: string): ConversationRoleMaterials {
  return new ConversationRoleMaterials({
    role_text: WORKER_ROLE_TEXT,
    identity_environment_variables: [
      ['PLAN_ACTOR', 'worker'],
      ['PLAN_TICKET_ID', ticket_id],
    ],
  });
}
export function chief_conversation_role_materials(
  shared_workspace_folder: string,
): ConversationRoleMaterials {
  return new ConversationRoleMaterials({
    role_text: chief_role_text(shared_workspace_folder),
    identity_environment_variables: [['PLAN_ACTOR', 'chief']],
  });
}
export function manager_role_materials(
  manager_id: string,
  shared_workspace_folder: string,
): ConversationRoleMaterials {
  return new ConversationRoleMaterials({
    role_text: manager_role_text(shared_workspace_folder),
    identity_environment_variables: [
      ['PLAN_ACTOR', 'manager'],
      ['PLAN_MANAGER_ID', manager_id],
    ],
  });
}
/** The resolved choice is `run_choice.ts`'s answer; these add what each role starts with. */
export function resolve_manager_conversation_start(o: {
  manager_id: string;
  choice: RunChoice;
  workspace_folder: string;
  shared_workspace_folder: string;
  machine_id: string;
}): ConversationStartValues {
  return {
    ...o.choice,
    role_materials: manager_role_materials(o.manager_id, o.shared_workspace_folder),
    workspace_folder: o.workspace_folder,
    access: FLOOR_DEFAULT_ACCESS,
    workspace_path_policy: 'home_relative',
    machine_id: o.machine_id,
  };
}
export function resolve_worker_conversation_start(o: {
  ticket_id: string;
  choice: RunChoice;
  workspace_folder: string;
  workspace_path_policy?: WorkspacePathPolicy;
  machine_id: string;
}): ConversationStartValues {
  return {
    ...o.choice,
    role_materials: worker_conversation_role_materials(o.ticket_id),
    workspace_folder: o.workspace_folder,
    workspace_path_policy: o.workspace_path_policy ?? 'home_relative',
    access: FLOOR_DEFAULT_ACCESS,
    machine_id: o.machine_id,
  };
}
export function resolve_agent_conversation_start(o: {
  choice: RunChoice;
  workspace_folder: string;
  shared_workspace_folder: string;
  machine_id: string;
}): ConversationStartValues {
  return {
    ...o.choice,
    role_materials: chief_conversation_role_materials(o.shared_workspace_folder),
    workspace_folder: o.workspace_folder,
    access: FLOOR_DEFAULT_ACCESS,
    workspace_path_policy: 'home_relative',
    machine_id: o.machine_id,
  };
}
