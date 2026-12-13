import { PlannerError } from '../core/contracts.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import { RETIRED_WORKER_TYPES } from './contracts.ts';
import { validate_workflow } from '../tickets/logic/rules/workflow.ts';
import type {
  WorkflowDefinition,
  WorkerTypeDefinition,
  WorkflowManifest,
  WorkerTypeManifest,
} from './contracts.ts';
export const KNOWN_TOOLSET_PROFILES: ReadonlySet<string> = new Set(['default']);
export function validate_definition(
  definition: WorkerTypeDefinition,
  source: 'new' | 'saved',
  known_skills: ReadonlySet<string>,
  known_toolset_profiles: ReadonlySet<string> = KNOWN_TOOLSET_PROFILES,
): void {
  validate_workflow(definition, source);
  const worker_type = definition.worker_type,
    profile = definition.worker_profile;
  if (!known_skills.has(profile.specialist_skill))
    throw new PlannerError('validation', 'worker profile references an unknown skill', {
      worker_type,
      specialist_skill: profile.specialist_skill,
    });
  if (!known_toolset_profiles.has(profile.toolset_profile))
    throw new PlannerError('validation', 'worker profile references an unknown toolset profile', {
      worker_type,
      toolset_profile: profile.toolset_profile,
    });
  // A saved default may name a backend this build lacks. A Ticket created from it is refused.
  parse_backend_instance_id(profile.default_backend);
  if (typeof profile.default_model !== 'string' || !profile.default_model.trim())
    throw new PlannerError('validation', 'default_model must be a non-empty string', {
      worker_type,
      default_model: profile.default_model,
    });
  if (
    profile.default_reasoning_effort !== null &&
    (typeof profile.default_reasoning_effort !== 'string' ||
      !profile.default_reasoning_effort.trim())
  )
    throw new PlannerError(
      'validation',
      'default_reasoning_effort must be null or a non-empty string',
      { worker_type, default_reasoning_effort: profile.default_reasoning_effort },
    );
}
export function workflow_manifest(
  definition: WorkflowDefinition,
  worker_type: string | null = null,
  specialist_skill: string | null = null,
): WorkflowManifest {
  return {
    worker_type,
    label: definition.label,
    guidance: definition.guidance,
    stages: definition.stages.map((s) => ({ ...s })),
    fields: definition.fields.map((f) => ({ ...f })),
    advance: Object.fromEntries(
      definition.stages.flatMap((s, i) =>
        s.is_terminal ? [] : [[s.id, definition.stages[i + 1].id]],
      ),
    ),
    ceiling_range: definition.stages.map((s) => s.id),
    default_ceiling: definition.stages[0].id,
    worker_profile_id: specialist_skill,
  };
}
export class WorkerTypeRegistry {
  private readonly definitions: ReadonlyMap<string, WorkerTypeDefinition>;
  constructor(
    definitions: Iterable<WorkerTypeDefinition>,
    known_skills: ReadonlySet<string>,
    known_toolset_profiles: ReadonlySet<string> = KNOWN_TOOLSET_PROFILES,
  ) {
    const table = new Map<string, WorkerTypeDefinition>();
    for (const definition of definitions) {
      if (table.has(definition.worker_type))
        throw new PlannerError('validation', 'duplicate worker type id', {
          worker_type: definition.worker_type,
        });
      validate_definition(definition, 'saved', known_skills, known_toolset_profiles);
      // The configured registry is immutable, just like Python's frozen declarations.
      const value = structuredClone(definition);
      value.stages.forEach(Object.freeze);
      value.fields.forEach(Object.freeze);
      Object.freeze(value.stages);
      Object.freeze(value.fields);
      Object.freeze(value.worker_profile);
      Object.freeze(value);
      table.set(value.worker_type, value);
    }
    this.definitions = table;
  }
  registered_worker_types(): string[] {
    return [...this.definitions.keys()];
  }
  supported_worker_types(): string[] {
    return this.registered_worker_types().filter((t) => !RETIRED_WORKER_TYPES.has(t));
  }
  require(worker_type: string): WorkerTypeDefinition {
    const definition = this.definitions.get(worker_type);
    if (!definition) throw new PlannerError('not_found', 'unknown worker type', { worker_type });
    return definition;
  }
  manifest(worker_type: string): WorkerTypeManifest {
    const definition = this.require(worker_type),
      profile = definition.worker_profile;
    return {
      ...workflow_manifest(definition, worker_type, profile.specialist_skill),
      worker_type,
      worker_profile_id: profile.specialist_skill,
      creatable: !RETIRED_WORKER_TYPES.has(worker_type),
      default_backend: profile.default_backend,
      default_model: profile.default_model,
      default_reasoning_effort: profile.default_reasoning_effort,
    };
  }
}
