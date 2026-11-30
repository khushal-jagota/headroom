/**
 * The one owner of which backend, model and reasoning effort a conversation runs with.
 *
 * A choice is always whole. A sender's pick is completed once, here, at the edge where it
 * arrives. Past the edge a message carries a whole change or none, and nothing fills in parts.
 */
import { PlannerError } from '../../core/contracts.ts';
import type { BackendInstanceId } from '../../drivers/core/identity.ts';

/** A whole choice. A null effort is the model's own default. */
export interface RunChoice {
  readonly backend_key: BackendInstanceId;
  readonly model: string;
  readonly reasoning_effort: string | null;
}
/** What a message asks its conversation to run with. A conversation's backend is fixed. */
export interface SelectionChange {
  readonly model: string;
  readonly reasoning_effort: string | null;
}
/**
 * What a sender named, as a body or an older peer sends it. An absent key is undefined. A null
 * effort that is present names the model's default.
 */
export interface NamedChoice {
  readonly backend_key?: BackendInstanceId | null;
  readonly model?: string | null;
  readonly reasoning_effort?: string | null;
}

function same_choice(a: RunChoice, b: RunChoice): boolean {
  return (
    a.backend_key === b.backend_key &&
    a.model === b.model &&
    a.reasoning_effort === b.reasoning_effort
  );
}

/** Whether a sender named any part of a choice. */
export function names_a_choice(named: NamedChoice): boolean {
  return named.backend_key != null || named.model != null || named.reasoning_effort !== undefined;
}
/**
 * The whole pick a sender made against what runs now, or null when it changes nothing.
 *
 * A missing model or effort keeps the base's on the same backend. Another backend has to name
 * its model, and its effort is the model's default unless named. A conversation that exists
 * keeps its backend.
 */
export function whole_pick(
  named: NamedChoice,
  base: RunChoice,
  options: { readonly backend_fixed: boolean },
): RunChoice | null {
  const backend_key = named.backend_key ?? base.backend_key;
  const same_backend = backend_key === base.backend_key;
  if (!same_backend && options.backend_fixed)
    throw new PlannerError(
      'validation',
      'a conversation keeps its backend; start a new conversation to use another one',
      { backend_key, current_backend_key: base.backend_key },
    );
  if (!same_backend && (named.model == null || !named.model.trim()))
    throw new PlannerError('validation', 'a choice of another backend has to name its model', {
      backend_key,
    });
  const pick: RunChoice = {
    backend_key,
    model: named.model != null && named.model.trim() ? named.model : base.model,
    reasoning_effort:
      named.reasoning_effort !== undefined
        ? named.reasoning_effort
        : same_backend
          ? base.reasoning_effort
          : null,
  };
  return same_choice(pick, base) ? null : pick;
}

/** The change a message carries for a pick. */
export function selection_change_of(pick: RunChoice | null): SelectionChange | null {
  return pick === null ? null : { model: pick.model, reasoning_effort: pick.reasoning_effort };
}

/**
 * The executor protocol's three change fields. Older machines speak them, so the wire keeps
 * them. This build always writes a whole change into them.
 */
export interface WireSelectionFields {
  readonly model_change?: string | null;
  readonly reasoning_effort_change?: string | null;
  readonly reasoning_effort_is_set?: boolean;
}
export function wire_selection_fields(
  change: SelectionChange | null,
): Required<WireSelectionFields> {
  return change === null
    ? { model_change: null, reasoning_effort_change: null, reasoning_effort_is_set: false }
    : {
        model_change: change.model,
        reasoning_effort_change: change.reasoning_effort,
        reasoning_effort_is_set: true,
      };
}
/** A change read from the wire. An older peer can send a part, which `whole_pick` completes. */
export function selection_change_from_wire(
  fields: WireSelectionFields,
  running: { readonly model: string | null; readonly reasoning_effort: string | null },
): SelectionChange | null {
  const effort_named =
    Boolean(fields.reasoning_effort_is_set) || fields.reasoning_effort_change != null;
  const effort = effort_named ? (fields.reasoning_effort_change ?? null) : undefined;
  if (running.model === null)
    return fields.model_change == null
      ? null
      : {
          model: fields.model_change,
          reasoning_effort: effort === undefined ? running.reasoning_effort : effort,
        };
  // The backend cannot change on the wire, so any one key stands for both sides of it.
  const backend_key = '' as BackendInstanceId;
  return selection_change_of(
    whole_pick(
      { model: fields.model_change, reasoning_effort: effort },
      { backend_key, model: running.model, reasoning_effort: running.reasoning_effort },
      { backend_fixed: true },
    ),
  );
}
