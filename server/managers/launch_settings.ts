import { require_usable_model } from '../conversation/backend_state.ts';
/** Exact Manager launch choices used by the shared message dispatcher. */
import { require_conversation_backend_key } from '../conversation/contracts.ts';
import { validate_launch_defaults } from '../worker_settings/service.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { built_in_driver_of } from '../drivers/built_in_manifests.ts';
import type { ConversationStartValues } from '../runtime/logic/conversation_start_resolution.ts';
import type { RunChoice } from '../conversation/logic/run_choice.ts';
import { read_conversation_run_choice } from '../conversation/record/data/run_choice.ts';
import { read_manager } from './data.ts';
import { agent_machine_id } from '../machines/conversation_machine.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import type { ManagerLaunchConfiguration } from './contracts.ts';
/** A Manager's choice is checked on the machine of its next conversation; defaults on the home. */
export function validate_launch_configuration(
  sql: ReadSql,
  value: ManagerLaunchConfiguration,
  manager_id: string | null = null,
): void {
  const refusal = built_in_driver_of(value.employee_backend)?.launch_model_refusal?.(
    value.employee_launch_model,
  );
  if (refusal) throw new PlannerError('validation', refusal);
  require_usable_model(
    sql,
    value.employee_backend,
    value.employee_launch_model,
    manager_id === null
      ? HOME_MACHINE_ID
      : agent_machine_id(sql, { kind: 'manager', id: manager_id }),
  );
}
/**
 * A Manager's saved choice, changed since its conversation started, rides the next message the
 * owner did not pick for. A steer into the running turn carries no change.
 */
export function manager_reuse_pick(
  sql: ReadSql,
  manager_id: string,
  conversation_id: string,
  values: ConversationStartValues | null,
  pick: RunChoice | null,
  steer_current_turn: boolean,
): RunChoice | null {
  const item = read_manager(sql, manager_id).item;
  if (
    pick !== null ||
    !item.launch_configuration_is_explicit ||
    values === null ||
    steer_current_turn
  )
    return pick;
  const running = read_conversation_run_choice(sql, conversation_id);
  if (running === null || running.backend_key !== values.backend_key) return null;
  return running.model === values.model && running.reasoning_effort === values.reasoning_effort
    ? null
    : {
        backend_key: values.backend_key,
        model: values.model,
        reasoning_effort: values.reasoning_effort,
      };
}

export function parse_launch_configuration(raw: unknown): ManagerLaunchConfiguration {
  const defaults = validate_launch_defaults(raw);
  return {
    ...defaults,
    employee_backend: require_conversation_backend_key(defaults.employee_backend),
  };
}
export function launch_configuration_json(
  configuration: ManagerLaunchConfiguration,
): Record<string, unknown> {
  return { ...configuration };
}
