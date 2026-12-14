/** An ACP child inherits a short allowlist, then its agent's values, then conversation identity. */
import {
  LAUNCH_TOKEN_ENVIRONMENT_NAME,
  UNIDENTIFIED_LAUNCH_TOKEN,
} from '../../agent_identity/contracts.ts';
import type { ResolvedConversationStart } from '../../conversation/contracts.ts';
import { driver_environment } from '../core/environment.ts';

export function acp_child_environment(
  overrides: readonly (readonly [string, string])[],
  resolved_start: Pick<ResolvedConversationStart, 'role_materials'>,
  inherited: Readonly<NodeJS.ProcessEnv> = process.env,
): Record<string, string> {
  const environment = driver_environment(inherited);
  Object.assign(environment, Object.fromEntries(overrides));
  environment[LAUNCH_TOKEN_ENVIRONMENT_NAME] = UNIDENTIFIED_LAUNCH_TOKEN;
  Object.assign(
    environment,
    Object.fromEntries(resolved_start.role_materials?.identity_environment_variables ?? []),
  );
  return environment;
}
