import { RequestError } from '@agentclientprotocol/sdk/unstable';
import { ensure_cli_compatible } from '../../conversation/backends/cli_compatibility.ts';
import { answer, model } from '../../conversation/snapshot/catalogs/readers.ts';
import {
  backend_io_is_test,
  executable_override,
} from '../../conversation/snapshot/environment.ts';
import { expand_path } from '../../environments/paths.ts';
import { worker_process_root_environment } from '../../worker_supervision/config.ts';
import { acp_command, create_catalog, type AcpCatalog } from '../acp/catalog.ts';
import { create_acp_child_factory } from '../acp/child.ts';
import type { DriverCreateInput, DriverInstance } from '../core/driver.ts';
import type {
  ExecutorDriver,
  ExecutorDriverHost,
  ExecutorCatalogCustody,
} from '../core/executor.ts';
import type { DriverHost } from '../core/host.ts';
import { grok_build_driver as driver } from './driver.ts';

type Host = Omit<ExecutorDriverHost, 'home'>;

function sign_in_error(error: unknown) {
  return error instanceof RequestError && error.code === -32000
    ? 'Grok Build requires authentication. Run `grok login` on this machine.'
    : null;
}

function configuration(env: DriverHost['environment']): (readonly [string, string])[] {
  return env.GROK_HOME ? [['GROK_HOME', env.GROK_HOME]] : [];
}

// Both the retired and unified CLIs understand "agent stdio". Check the banner before either ACP launch.
function source(host: Host): AcpCatalog {
  return {
    async environment(env) {
      await ensure_cli_compatible(driver.driver_kind, host.executable, {
        children: host.one_shot_children,
        environment: env,
      });
      return configuration(env);
    },
    driver,
    launch_args: ['agent', 'stdio'],
    sign_in_error,
    async read_models(session) {
      const option = session.configOptions?.find((o) => o.category === 'model');
      const choices =
        option?.type === 'select'
          ? option.options.flatMap((o) => ('value' in o ? [o] : o.options))
          : [];
      if (!choices.length || option?.type !== 'select')
        return answer({
          diagnoses: ['Grok Build offered no models. Check `grok models` on this machine.'],
        });
      return answer({
        models: choices.map(({ value, name }) => model({ model_id: value, display_name: name })),
        default_model_id: option.currentValue,
        complete: true,
      });
    },
  };
}

function catalog(host: Host, custody?: ExecutorCatalogCustody) {
  return create_catalog(source(host), host, custody);
}

function child_factory(host: Host, root?: string) {
  const command = source(host);
  return create_acp_child_factory(
    {
      label: driver.client.label,
      requires_sign_in: sign_in_error,
      async launch(start) {
        const overrides = [
          ...(await command.environment(host.environment, start.workspace_folder)),
        ];
        overrides.push(['PLAN_SERVER_URL', host.panels_server_url]);
        if (root) overrides.push(worker_process_root_environment(root));
        return {
          argv: acp_command(command, host.executable),
          environment_overrides: overrides,
          inherited_environment: host.environment,
        };
      },
    },
    host,
  );
}

export const executor: ExecutorDriver = { child_factory, catalog };

export function create_instance(input: DriverCreateInput<null>, host: DriverHost): DriverInstance {
  const { manifest, driver_kind, capabilities, plan_selection_transition } = driver;
  const executable =
    executable_override(manifest.executable, host.environment, expand_path) ??
    host.executable_on_path(manifest.executable.name);
  const local = { ...host, executable };
  const models = create_catalog(
    source(local),
    host.test_mode || backend_io_is_test() ? null : host,
  );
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
