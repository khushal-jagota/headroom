import { isDeepStrictEqual } from 'node:util';
import { PlannerError } from '../../core/contracts.ts';
import type { WorkerProfile, WorkerTypeDefinition } from '../../worker_types/contracts.ts';
import type { ManagedWorkerLaunchDefaults } from '../contracts.ts';

export function launch_defaults(profile: WorkerProfile): ManagedWorkerLaunchDefaults {
  return {
    employee_backend: profile.default_backend,
    employee_launch_model: profile.default_model,
    employee_launch_reasoning_effort: profile.default_reasoning_effort,
  };
}

function with_defaults(
  definition: WorkerTypeDefinition,
  defaults: ManagedWorkerLaunchDefaults,
): WorkerTypeDefinition {
  return {
    ...definition,
    worker_profile: {
      ...definition.worker_profile,
      default_backend: defaults.employee_backend,
      default_model: defaults.employee_launch_model,
      default_reasoning_effort: defaults.employee_launch_reasoning_effort,
    },
  };
}

function conflict(worker_type: string, missing = false): never {
  throw new PlannerError(
    'revision_conflict',
    missing
      ? 'This preset already exists. Include the original record as edited_from to edit it.'
      : 'This preset changed since you opened it. Reload it to see the saved version, then make your edit again.',
    { worker_type },
  );
}

export function change_launch_defaults(
  stored: WorkerTypeDefinition,
  original: unknown,
  next: ManagedWorkerLaunchDefaults,
): WorkerTypeDefinition {
  // A stored backend can be unavailable now. Only the new selection must be usable.
  if (!isDeepStrictEqual(launch_defaults(stored.worker_profile), original))
    conflict(stored.worker_type, original == null);
  return with_defaults(stored, next);
}

/** The model picker owns the launch defaults. All other preset fields form one edit. */
export function resolve_preset_save(
  stored: WorkerTypeDefinition | null,
  original: WorkerTypeDefinition | null,
  submitted: WorkerTypeDefinition,
  edits_skill: boolean,
): WorkerTypeDefinition {
  const { worker_type } = submitted;
  if (!original) {
    if (stored) conflict(worker_type, true);
    return submitted;
  }
  if (!stored || original.worker_type !== worker_type) conflict(worker_type);

  const before = launch_defaults(original.worker_profile);
  const next = launch_defaults(submitted.worker_profile);
  const changes_model = !isDeepStrictEqual(before, next);
  const current = changes_model ? change_launch_defaults(stored, before, next) : stored;
  if (
    changes_model &&
    !edits_skill &&
    isDeepStrictEqual(with_defaults(submitted, before), original)
  )
    return current;

  if (!isDeepStrictEqual(with_defaults(stored, before), original)) conflict(worker_type);
  return changes_model
    ? submitted
    : with_defaults(submitted, launch_defaults(stored.worker_profile));
}
