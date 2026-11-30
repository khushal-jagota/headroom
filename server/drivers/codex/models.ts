/** Codex model ids: the family and version rules, and the launch refusal. Pure. */
import type { DriverModelRules } from '../core/driver.ts';
import type { SelectionTransitionInput, SelectionTransitionPlan } from '../core/selection.ts';

const VARIANTS = new Set(['sol', 'astra', 'luna', 'codex', 'mini', 'nano', 'pro', 'terra']);
const VERSION = /^gpt-(\d+(?:\.\d+)*)(?:-([a-z][a-z0-9-]*))?$/;
const NAMED = /^gpt-\d+(?:\.\d+)*(?:-[a-z0-9]+)*$/;

export const codex_models: DriverModelRules = {
  variant(model_id) {
    if (VARIANTS.has(model_id) || model_id === 'gpt') return model_id;
    const match = VERSION.exec(model_id);
    return match && match[0] === model_id ? match[2] || 'gpt' : null;
  },
  version(model_id) {
    const match = VERSION.exec(model_id);
    return match && match[0] === model_id ? match[1].split('.').map(Number) : [];
  },
  /** gpt-6.1-sol is GPT 6.1 Sol. */
  readable_name(model_id) {
    if (!NAMED.test(model_id)) return null;
    const words = model_id.slice(4).split('-');
    return ['GPT', ...words.map((word) => word[0].toUpperCase() + word.slice(1))].join(' ');
  },
};
export function codex_launch_model_refusal(model: string): string | null {
  return model === 'sol'
    ? 'The legacy Codex model "sol" cannot run. Choose an explicit Codex model ' +
        "in this Manager's model settings before you retry."
    : null;
}

/**
 * Codex pins a thread's reasoning effort when the thread starts or resumes. A turn that names
 * another effort runs on the pinned one, so an effort change needs a fresh child, which resumes
 * the thread on the new effort. A model change applies to the next turn.
 */
export function codex_selection_transition(
  input: SelectionTransitionInput,
): SelectionTransitionPlan {
  return input.target.reasoning_effort === input.current.reasoning_effort
    ? { type: 'apply_on_next_turn' }
    : { type: 'restart_session' };
}
