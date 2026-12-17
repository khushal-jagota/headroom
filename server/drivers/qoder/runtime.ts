import { RequestError } from '@agentclientprotocol/sdk/unstable';
import { answer, model } from '../../conversation/snapshot/catalogs/readers.ts';
import type { AcpCatalog } from '../acp/catalog.ts';
import { acp_runtime } from '../acp/runtime.ts';
import { qoder_driver } from './driver.ts';

function configuration(env: Readonly<NodeJS.ProcessEnv>): (readonly [string, string])[] {
  return env.QODER_CONFIG_DIR ? [['QODER_CONFIG_DIR', env.QODER_CONFIG_DIR]] : [];
}

function sign_in_error(error: unknown): string | null {
  return error instanceof RequestError &&
    (error.code === -32000 || (error.code === 500 && /^Not logged in\b/i.test(error.message)))
    ? 'Check the Qoder CLI login or run `qoder login` on this machine.'
    : null;
}

const catalog: AcpCatalog = {
  driver: qoder_driver,
  launch_args: ['--acp'],
  sign_in_error,
  async environment(env) {
    return configuration(env);
  },
  async read_models(session) {
    const option = session.configOptions?.find((o) => o.category === 'model');
    if (option?.type !== 'select' || !option.options.length)
      return answer({
        diagnoses: ['Qoder CLI offered no models. Check the provider with `qoder --list-models`.'],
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
  { label: qoder_driver.client.label, requires_sign_in: sign_in_error },
  configuration,
);
