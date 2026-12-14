import { RequestError } from '@agentclientprotocol/sdk/unstable';
import { answer, model } from '../../conversation/snapshot/catalogs/readers.ts';
import type { AcpCatalog } from '../acp/catalog.ts';
import { acp_runtime } from '../acp/runtime.ts';
import { vibe_driver } from './driver.ts';

function configuration(env: Readonly<NodeJS.ProcessEnv>): (readonly [string, string])[] {
  return env.VIBE_HOME ? [['VIBE_HOME', env.VIBE_HOME]] : [];
}

function sign_in_error(error: unknown): string | null {
  return error instanceof RequestError && error.code === -32000
    ? `${error.message} Check the provider login in Mistral Vibe on this machine.`
    : null;
}

const catalog: AcpCatalog = {
  driver: vibe_driver,
  launch_args: [],
  sign_in_error,
  async environment(env) {
    return configuration(env);
  },
  async read_models(session) {
    const option = session.configOptions?.find((o) => o.category === 'model');
    if (option?.type !== 'select' || !option.options.length)
      return answer({
        diagnoses: ['Mistral Vibe offered no models. Check the Vibe configuration.'],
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
  { label: vibe_driver.client.label, requires_sign_in: sign_in_error },
  configuration,
);
