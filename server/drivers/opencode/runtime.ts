import { acp_runtime } from '../acp/runtime.ts';
import { configuration, sign_in_error } from './configuration.ts';
import { catalog } from './catalog.ts';

export const { executor, create_instance } = acp_runtime(
  catalog,
  {
    label: 'OpenCode',
    // This version runs the prompt service in the ACP process. See the shared ACP README.
    turn_ends_with_process: (agent) => agent.name === 'OpenCode' && agent.version === '1.19.6',
    requires_sign_in: sign_in_error,
  },
  configuration,
);
