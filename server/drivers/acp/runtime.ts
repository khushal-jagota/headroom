import type { AcpFlavor } from './flavor.ts';
import { acp_command, create_catalog, type AcpCatalog } from './catalog.ts';
import {
  backend_io_is_test,
  executable_override,
} from '../../conversation/snapshot/environment.ts';
import { expand_path } from '../../environments/paths.ts';
import { worker_process_root_environment } from '../../worker_supervision/config.ts';
import { create_acp_child_factory } from './child.ts';
import type { DriverCreateInput, DriverInstance } from '../core/driver.ts';
import type { DriverHost } from '../core/host.ts';
import type { ExecutorDriver, ExecutorDriverHost } from '../core/executor.ts';
export function acp_runtime(
  source: AcpCatalog,
  flavor: Omit<AcpFlavor, 'launch'>,
  configuration: (environment: DriverHost['environment']) => (readonly [string, string])[],
) {
  function child_factory(
    host: Pick<
      ExecutorDriverHost,
      'executable' | 'panels_server_url' | 'environment' | 'child_processes' | 'worker_supervision'
    >,
    root?: string,
  ) {
    const overrides = configuration(host.environment);
    overrides.push(['PLAN_SERVER_URL', host.panels_server_url]);
    if (root) overrides.push(worker_process_root_environment(root));
    return create_acp_child_factory(
      {
        ...flavor,
        launch: () => ({
          argv: acp_command(source, host.executable),
          environment_overrides: overrides,
          inherited_environment: host.environment,
        }),
      },
      host,
    );
  }

  const executor: ExecutorDriver = {
    child_factory,
    catalog: (host, custody) => create_catalog(source, host, custody),
  };

  function create_instance(input: DriverCreateInput<null>, host: DriverHost): DriverInstance {
    const { manifest, driver_kind, capabilities, plan_selection_transition } = source.driver;
    const executable =
      executable_override(manifest.executable, host.environment, expand_path) ??
      host.executable_on_path(manifest.executable.name);
    const catalog = create_catalog(source, host.test_mode || backend_io_is_test() ? null : host);
    return {
      instance_id: input.instance_id,
      driver_kind,
      capabilities,
      plan_selection_transition,
      supervises_local_launches: true,
      child_factory: child_factory({ ...host, executable }, host.worker_process_root),
      status: catalog.status,
      dispose: catalog.shutdown,
    };
  }
  return { executor, create_instance };
}
