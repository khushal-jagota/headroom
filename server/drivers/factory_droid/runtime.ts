import { RequestError } from '@agentclientprotocol/sdk/unstable';
import { answer, model } from '../../conversation/snapshot/catalogs/readers.ts';
import { create_acp_child_factory } from '../acp/child.ts';
import { acp_command, create_catalog, type AcpCatalog } from '../acp/catalog.ts';
import type { BackendChildFactory } from '../../conversation/backends/contracts.ts';
import {
  backend_io_is_test,
  executable_override,
} from '../../conversation/snapshot/environment.ts';
import { expand_path } from '../../environments/paths.ts';
import { worker_process_root_environment } from '../../worker_supervision/config.ts';
import type { DriverCreateInput, DriverInstance } from '../core/driver.ts';
import type { DriverHost } from '../core/host.ts';
import type { ExecutorDriver, ExecutorDriverHost } from '../core/executor.ts';
import { factory_droid_driver } from './driver.ts';

function configuration(env: Readonly<NodeJS.ProcessEnv>): (readonly [string, string])[] {
  const overrides: (readonly [string, string])[] = [
    ['DROID_DISABLE_AUTO_UPDATE', 'true'],
    ['FACTORY_DROID_AUTO_UPDATE_ENABLED', 'false'],
  ];
  if (env.FACTORY_HOME_OVERRIDE)
    overrides.push(['FACTORY_HOME_OVERRIDE', env.FACTORY_HOME_OVERRIDE]);
  return overrides;
}

const sign_in_help = 'Run `droid` on this machine and sign in to Factory.';

function sign_in_error(error: unknown) {
  if (
    !(error instanceof RequestError) ||
    error.code !== -32000 ||
    !error.message.startsWith('Authentication required:')
  )
    return null;
  // The ACP child retains the original error as its cause. Droid includes a device code.
  error.message = 'Authentication required: ' + sign_in_help;
  return sign_in_help;
}

const catalog: AcpCatalog = {
  driver: factory_droid_driver,
  launch_args: ['exec', '--output-format', 'acp-daemon'],
  sign_in_error,
  async environment(env) {
    return configuration(env);
  },
  async read_models(session) {
    const option = session.configOptions?.find((o) => o.category === 'model');
    if (option?.type !== 'select' || !option.options.length)
      return answer({
        diagnoses: ['Factory Droid offered no models. Check your account and settings in `droid`.'],
      });
    const entries = option.options.flatMap((o) => ('value' in o ? [o] : o.options));
    return answer({
      models: entries.map(({ value, name }) => model({ model_id: value, display_name: name })),
      default_model_id: option.currentValue,
      complete: true,
    });
  },
};

function child_factory(host: Omit<ExecutorDriverHost, 'home'>, root?: string): BackendChildFactory {
  return create_acp_child_factory(
    {
      label: factory_droid_driver.client.label,
      requires_sign_in: sign_in_error,
      launch() {
        const overrides = configuration(host.environment);
        overrides.push(['PLAN_SERVER_URL', host.panels_server_url]);
        if (root) overrides.push(worker_process_root_environment(root));
        return {
          argv: acp_command(catalog, host.executable),
          environment_overrides: overrides,
          inherited_environment: host.environment,
        };
      },
    },
    host,
  );
}

export const executor: ExecutorDriver = {
  child_factory,
  catalog: (host, custody) => create_catalog(catalog, host, custody),
};

export function create_instance(input: DriverCreateInput<null>, host: DriverHost): DriverInstance {
  const { manifest, driver_kind, capabilities, plan_selection_transition } = factory_droid_driver;
  const executable =
    executable_override(manifest.executable, host.environment, expand_path) ??
    host.executable_on_path(manifest.executable.name);
  const local = { ...host, executable };
  const models = create_catalog(catalog, host.test_mode || backend_io_is_test() ? null : host);
  return {
    instance_id: input.instance_id,
    driver_kind,
    capabilities,
    plan_selection_transition,
    supervises_local_launches: true,
    child_factory: child_factory(local, host.worker_process_root),
    status: models.status,
    dispose: models.shutdown,
  };
}
