import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { RequestError } from '@agentclientprotocol/sdk/unstable';
import { answer, model } from '../../conversation/snapshot/catalogs/readers.ts';
import type { AcpCatalog } from '../acp/catalog.ts';
import { acp_runtime } from '../acp/runtime.ts';
import { copilot_driver } from './driver.ts';

function configuration(env: Readonly<NodeJS.ProcessEnv>): (readonly [string, string])[] {
  const home = resolve(env.COPILOT_HOME || join(env.HOME || homedir(), '.copilot'));
  // Copilot tries gh auth token after its own login, and normally reloads shell profiles.
  return [
    ['COPILOT_HOME', home],
    ['HOME', join(home, 'panels-home')],
    ['GH_CONFIG_DIR', '/dev/null'],
    ['GIT_CONFIG_GLOBAL', '/dev/null'],
    ['COPILOT_DISABLE_LOGIN_SHELL_ENV', '1'],
    ...['COPILOT_OFFLINE', 'COPILOT_PROVIDERS_CONFIG', 'COPILOT_MODEL'].flatMap((name) =>
      env[name] ? [[name, env[name]] as const] : [],
    ),
  ];
}

function sign_in_error(error: unknown) {
  return error instanceof RequestError && error.code === -32000
    ? 'GitHub Copilot CLI requires authentication. Run `copilot login` on this machine or configure a local provider.'
    : null;
}

export const catalog: AcpCatalog = {
  driver: copilot_driver,
  launch_args: ['--acp', '--stdio'],
  sign_in_error,
  async environment(env) {
    return configuration(env);
  },
  async read_models(session, choose) {
    const option = session.configOptions?.find((o) => o.category === 'model');
    if (option?.type !== 'select' || !option.options.length)
      return answer({
        diagnoses: [
          'GitHub Copilot CLI offered no models. Check /model in Copilot on this machine.',
        ],
      });
    let entries = option.options.flatMap((o) => ('value' in o ? [o] : o.options));
    // Copilot 1.0.125 offers Auto even to local providers that reject it.
    if (option.currentValue !== 'auto' && entries.some((o) => o.value === 'auto')) {
      try {
        await choose(option.id, 'auto');
      } catch (error) {
        if (!(error instanceof RequestError) || !error.message.includes('Auto is unavailable'))
          throw error;
        entries = entries.filter((o) => o.value !== 'auto');
      }
    }
    return answer({
      models: entries.map(({ value, name }) =>
        model({ model_id: value, display_name: name, reasoning_effort_options: null }),
      ),
      default_model_id: option.currentValue,
      complete: true,
    });
  },
};
export const { executor, create_instance } = acp_runtime(
  catalog,
  { label: copilot_driver.client.label, requires_sign_in: sign_in_error },
  configuration,
);
