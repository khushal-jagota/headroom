import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { RequestError } from '@agentclientprotocol/sdk/unstable';
import { answer, model } from '../../conversation/snapshot/catalogs/readers.ts';
import type { AcpCatalog } from '../acp/catalog.ts';
import { acp_runtime } from '../acp/runtime.ts';
import { maki_driver } from './driver.ts';

function configuration(env: Readonly<NodeJS.ProcessEnv>): (readonly [string, string])[] {
  if (!env.PLAN_MAKI_CONFIG_ROOT) return [];
  const root = resolve(env.PLAN_MAKI_CONFIG_ROOT);
  // The installer can supply the account default explicitly, with symlinks resolved.
  const account_config = join(env.HOME || homedir(), '.config');
  if (
    root === account_config ||
    (existsSync(account_config) && root === realpathSync(account_config))
  )
    return [];
  // Maki keeps logins, trust and sessions under HOME, outside its configuration tree.
  return [
    ['HOME', root],
    ['XDG_CONFIG_HOME', root],
  ];
}

function sign_in_error(error: unknown): string | null {
  return error instanceof RequestError && error.code === -32000
    ? `${error.message} Check the provider on this machine with \`maki auth login\`.`
    : null;
}

const catalog: AcpCatalog = {
  driver: maki_driver,
  launch_args: ['--background-timeout', '0', 'acp'],
  sign_in_error,
  async environment(env) {
    return configuration(env);
  },
  async read_models(session) {
    const option = session.configOptions?.find((o) => o.category === 'model');
    if (option?.type !== 'select' || !option.options.length)
      return answer({
        diagnoses: ['Maki offered no models. Check the provider with `maki models`.'],
      });
    const entries = option.options.flatMap((o) => ('value' in o ? [o] : o.options));
    return answer({
      models: entries.map(({ value, name }) => model({ model_id: value, display_name: name })),
      default_model_id: option.currentValue,
      complete: true,
    });
  },
};

export const { executor, create_instance } = acp_runtime(
  catalog,
  { label: maki_driver.client.label, requires_sign_in: sign_in_error },
  configuration,
);
