import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { answer, model } from '../../conversation/snapshot/catalogs/readers.ts';
import type { AcpCatalog } from '../acp/catalog.ts';
import { acp_runtime } from '../acp/runtime.ts';
import { home_path } from '../core/paths.ts';
import { oh_my_pi_driver } from './driver.ts';

function configuration(env: Readonly<NodeJS.ProcessEnv>): (readonly [string, string])[] {
  // Both CLIs read PI_CODING_AGENT_DIR. Only the omp child gets this value.
  const home = home_path(oh_my_pi_driver.manifest.home!, env, env.HOME || homedir(), {
    unset: '||',
    expand_configured: true,
  });
  return [['PI_CODING_AGENT_DIR', resolve(home)]];
}

const catalog: AcpCatalog = {
  driver: oh_my_pi_driver,
  launch_args: ['acp'],
  async environment(env) {
    return configuration(env);
  },
  async read_models(session) {
    const option = session.configOptions?.find((o) => o.category === 'model');
    if (option?.type !== 'select' || !option.options.length)
      return answer({
        // A successful session omits the model option when no provider offers models.
        complete: true,
        diagnoses: [
          'Oh My Pi offered no models. Run `omp` on this machine and check /login and /model.',
        ],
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
  { label: oh_my_pi_driver.client.label },
  configuration,
);
