import { PlannerError } from '../../core/contracts.ts';
import type { EmployeeLaunchConfiguration } from '../contracts.ts';
export function normalize_employee_launch_configuration(
  current: EmployeeLaunchConfiguration,
  candidate: EmployeeLaunchConfiguration,
): EmployeeLaunchConfiguration {
  if (
    current.employee_backend === candidate.employee_backend &&
    current.employee_launch_model === candidate.employee_launch_model &&
    current.employee_launch_reasoning_effort === candidate.employee_launch_reasoning_effort
  )
    return current;
  const model = candidate.employee_launch_model;
  if (model === null || !model.trim())
    throw new PlannerError('validation', "a Ticket's launch configuration has to name a model", {
      employee_backend: candidate.employee_backend,
    });
  if (
    candidate.employee_launch_reasoning_effort !== null &&
    !candidate.employee_launch_reasoning_effort.trim()
  )
    throw new PlannerError(
      'validation',
      'employee_launch_reasoning_effort must be a nonblank string',
    );
  return { ...candidate };
}
