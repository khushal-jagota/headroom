/** The answer that Dangerous mode gives to a permission ask. */
import type { PermissionAskOption } from '../events.ts';

const ALLOW_KINDS_IN_ORDER = ['allow_once', 'allow_always', 'allow_plan_bypass'];

/** The narrowest allow choice the agent offered, shown or withheld. Null if it offered none. */
export function dangerous_mode_option_id(ask: {
  readonly options: readonly PermissionAskOption[];
  readonly withheld_options: readonly PermissionAskOption[];
}): string | null {
  const offered = [...ask.options, ...ask.withheld_options];
  for (const kind of ALLOW_KINDS_IN_ORDER) {
    const option = offered.find((candidate) => candidate.option_kind === kind);
    if (option) return option.option_id;
  }
  return null;
}
