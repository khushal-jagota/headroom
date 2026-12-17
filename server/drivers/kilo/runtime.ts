import { RequestError } from '@agentclientprotocol/sdk/unstable';
import { answer, model } from '../../conversation/snapshot/catalogs/readers.ts';
import type { AcpCatalog } from '../acp/catalog.ts';
import { acp_runtime } from '../acp/runtime.ts';
import { kilo_driver } from './driver.ts';

function configuration(env: Readonly<NodeJS.ProcessEnv>): (readonly [string, string])[] {
  return [
    'KILO_CONFIG_DIR',
    'KILO_CONFIG',
    'XDG_CONFIG_HOME',
    'XDG_DATA_HOME',
    'XDG_STATE_HOME',
  ].flatMap((name) => (env[name] ? [[name, env[name]] as const] : []));
}

function sign_in_error(error: unknown): string | null {
  return error instanceof RequestError &&
    (error.code === -32000 || /invalid (?:provider )?api key/i.test(error.message))
    ? 'Check the Kilo Code provider credentials or run `kilo auth login` on this machine.'
    : null;
}

const catalog: AcpCatalog = {
  driver: kilo_driver,
  launch_args: ['acp'],
  sign_in_error,
  async environment(env) {
    // Keep discovery sessions out of Kilo's history.
    return [...configuration(env), ['KILO_DB', ':memory:'] as const];
  },
  async read_models(session) {
    const option = session.configOptions?.find((o) => o.category === 'model');
    if (option?.type !== 'select' || !option.options.length)
      return answer({
        diagnoses: ['Kilo Code offered no models. Check the provider with `kilo models`.'],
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
  { label: kilo_driver.client.label, requires_sign_in: sign_in_error },
  configuration,
);
